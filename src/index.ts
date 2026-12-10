// One JSON value in shared memory. Every thread that holds the buffer reads and changes the same value.
//
// Layout of the buffer:
//   cell 0   lock: 0 free, 1 taken, 2 taken and someone waits
//   cell 1   sequence: odd while a write is going on, so a reader can tell a torn read and retry
//   cell 2   length of the JSON text in bytes
//   cell 3   a mark that says the buffer was made by this library
//   byte 16  the JSON text as UTF-8
// Cells are 32-bit integers.

const LOCK = 0;
const SEQUENCE = 1;
const LENGTH = 2;
const MARK = 3;
const HEADER_BYTES = 16;
const MARK_VALUE = 0x534f424a; // "SOBJ"

const FREE = 0;
const TAKEN = 1;
const CONTENDED = 2;

const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const MIN_BYTES = 1024;

export interface SharedOptions {
  /** The most memory the value may ever take, in bytes. Memory is used only as the value grows. Default 16 MiB. */
  maxBytes?: number;
}

/** The same type with every object and array in it read-only, at any depth. */
export type DeepReadonly<T> = T extends (infer Item)[]
  ? readonly DeepReadonly<Item>[]
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

export interface Shared<T> {
  /** Send this to another thread and pass it to `attachShared` there. */
  readonly buffer: SharedArrayBuffer;
  /** The current value, frozen. Takes no lock. To change the value, use `set` or `update`. */
  get(): DeepReadonly<T>;
  /** Replaces the value. */
  set(value: T): void;
  /**
   * Changes the value while no other thread can. Change `data` in place or return a new value.
   * Waits for the lock by blocking the thread, which a browser forbids on its main thread: use `updateAsync` there.
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: a change that returns nothing is the usual one
  update(change: (data: T) => T | void): void;
  /** The same as `update`, but waits for the lock without blocking the thread. `change` may be async. */
  // biome-ignore lint/suspicious/noConfusingVoidType: a change that returns nothing is the usual one
  updateAsync(change: (data: T) => T | void | Promise<T | void>): Promise<void>;
  /** Grows by one with every change, in every thread. Starts again from 0 after 2,147,483,647. */
  readonly version: number;
  /** The size of the stored JSON in bytes. */
  readonly byteLength: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const encode = (value: unknown): Uint8Array => {
  const text = JSON.stringify(value);
  if (text === undefined) throw new TypeError('multithread-object: the value cannot be written as JSON');
  return encoder.encode(text);
};

const wholeCells = (bytes: number) => Math.ceil(bytes / 4) * 4;

// Buffers whose lock this thread holds now. A second set or update on one of them would wait for itself.
const held = new WeakSet<SharedArrayBuffer>();
// How many updateAsync calls of this thread wait for a lock. A wake-up may go to one of them while the thread
// sleeps in update(), where it cannot run; so with any of them waiting, update() wakes up by itself to look.
let asyncWaiters = 0;

/** Freezes a parsed JSON value all the way down. */
const freeze = <T>(value: T): DeepReadonly<T> => {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) freeze(inner);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
};

const isShared = (value: unknown): value is SharedArrayBuffer =>
  Object.prototype.toString.call(value) === '[object SharedArrayBuffer]';

const attach = <T>(buffer: SharedArrayBuffer): Shared<T> => {
  const header = new Int32Array(buffer, 0, HEADER_BYTES / 4);
  // No length given, so the view follows the buffer as it grows.
  const bytes = new Uint8Array(buffer, HEADER_BYTES);

  // The last value this thread parsed, and the sequence it belongs to.
  let cache: DeepReadonly<T>;
  let cachedAt = -1;
  let cached = false;
  // A browser's main thread may not block; found out on the first try.
  let mayBlock = true;

  /** Brings `cache` up to date without the lock. A read that overlaps a write is thrown away and done again. */
  const refresh = (): void => {
    for (;;) {
      const before = Atomics.load(header, SEQUENCE);
      if (cached && before === cachedAt) return;
      if (before & 1) {
        // A write is going on: wait for it for a moment where the thread may block, or just try again.
        if (mayBlock) {
          try {
            Atomics.wait(header, SEQUENCE, before, 1);
          } catch {
            mayBlock = false;
          }
        }
        continue;
      }
      const copy = bytes.slice(0, Atomics.load(header, LENGTH));
      // The copy above is a plain read. This check is a write as far as the processor is concerned, so it
      // cannot be moved before the copy.
      if (Atomics.compareExchange(header, SEQUENCE, before, before) !== before) continue;
      cache = freeze<T>(JSON.parse(decoder.decode(copy)));
      cachedAt = before;
      cached = true;
      return;
    }
  };

  /** Writes the value. The caller holds the lock. */
  const write = (value: T): void => {
    const encoded = encode(value);
    const length = Atomics.load(header, LENGTH);
    let same = encoded.length === length;
    for (let i = 0; same && i < length; i += 1) same = bytes[i] === encoded[i];
    if (same) return;
    cached = false;

    const needed = HEADER_BYTES + encoded.length;
    if (needed > buffer.byteLength) {
      const limit = buffer.growable ? buffer.maxByteLength : buffer.byteLength;
      if (needed > limit) {
        throw new RangeError(
          `multithread-object: the value needs ${needed} bytes and the limit is ${limit}; create it with a larger maxBytes`
        );
      }
      buffer.grow(Math.min(limit, wholeCells(Math.max(needed, buffer.byteLength * 2))));
    }

    Atomics.add(header, SEQUENCE, 1);
    bytes.set(encoded);
    Atomics.store(header, LENGTH, encoded.length);
    Atomics.add(header, SEQUENCE, 1);
    Atomics.notify(header, SEQUENCE);
  };

  const unlock = (): void => {
    held.delete(buffer);
    if (Atomics.exchange(header, LOCK, FREE) === CONTENDED) Atomics.notify(header, LOCK, 1);
  };

  const lock = (): void => {
    if (held.has(buffer)) {
      throw new Error(
        'multithread-object: this thread is in the middle of a change of this object; set() or update() now would wait forever'
      );
    }
    let state = Atomics.compareExchange(header, LOCK, FREE, TAKEN);
    if (state !== FREE) {
      if (state !== CONTENDED) state = Atomics.exchange(header, LOCK, CONTENDED);
      while (state !== FREE) {
        try {
          Atomics.wait(header, LOCK, CONTENDED, asyncWaiters > 0 ? 1 : Infinity);
        } catch {
          throw new Error(
            'multithread-object: another thread holds the lock and this thread may not block; use updateAsync() here'
          );
        }
        state = Atomics.exchange(header, LOCK, CONTENDED);
      }
    }
    held.add(buffer);
  };

  const lockAsync = async (): Promise<void> => {
    let state = Atomics.compareExchange(header, LOCK, FREE, TAKEN);
    if (state !== FREE) {
      if (state !== CONTENDED) state = Atomics.exchange(header, LOCK, CONTENDED);
      while (state !== FREE) {
        if (typeof Atomics.waitAsync === 'function') {
          const waiting = Atomics.waitAsync(header, LOCK, CONTENDED);
          if (waiting.async) {
            // Node does not count a waitAsync as work to stay alive for, so a timer stands in for it.
            const alive = setTimeout(() => undefined, 2 ** 31 - 1);
            asyncWaiters += 1;
            try {
              await waiting.value;
            } finally {
              asyncWaiters -= 1;
              clearTimeout(alive);
            }
          }
        } else {
          // An engine without waitAsync: look again a moment later.
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
        state = Atomics.exchange(header, LOCK, CONTENDED);
      }
    }
    held.add(buffer);
  };

  const get = (): DeepReadonly<T> => {
    refresh();
    return cache;
  };

  /** A parsed copy of its own for a change to work on. The caller holds the lock, so the bytes stand still. */
  const take = (): T => JSON.parse(decoder.decode(bytes.slice(0, Atomics.load(header, LENGTH))));

  const update: Shared<T>['update'] = (change) => {
    lock();
    try {
      const data = take();
      const result = change(data) as T | undefined;
      write(result === undefined ? data : result);
    } finally {
      unlock();
    }
  };

  const updateAsync: Shared<T>['updateAsync'] = async (change) => {
    await lockAsync();
    try {
      const data = take();
      const result = (await change(data)) as T | undefined;
      write(result === undefined ? data : result);
    } finally {
      unlock();
    }
  };

  return {
    buffer,
    get,
    set: (value) => {
      lock();
      try {
        write(value);
      } finally {
        unlock();
      }
    },
    update,
    updateAsync,
    get version() {
      return Atomics.load(header, SEQUENCE) >>> 1;
    },
    get byteLength() {
      return Atomics.load(header, LENGTH);
    },
  };
};

/** Puts a JSON value into new shared memory. Send `.buffer` to other threads. */
export const createShared = <T>(initial: T, { maxBytes = DEFAULT_MAX_BYTES }: SharedOptions = {}): Shared<T> => {
  if (typeof SharedArrayBuffer === 'undefined') {
    throw new Error(
      'multithread-object: SharedArrayBuffer is not available here; a web page needs cross-origin isolation for it'
    );
  }
  if (!Number.isInteger(maxBytes) || maxBytes < HEADER_BYTES + 4) {
    throw new RangeError('multithread-object: maxBytes must be a whole number of bytes, 20 or more');
  }
  const encoded = encode(initial);
  const limit = Math.floor(maxBytes / 4) * 4;
  const needed = HEADER_BYTES + encoded.length;
  if (needed > limit) {
    throw new RangeError(`multithread-object: the value needs ${needed} bytes and maxBytes is ${maxBytes}`);
  }
  const size = Math.min(limit, wholeCells(Math.max(needed, MIN_BYTES)));
  let buffer = new SharedArrayBuffer(size, { maxByteLength: limit });
  // An engine that cannot grow shared memory gets all of it at once.
  if (!buffer.growable && size < limit) buffer = new SharedArrayBuffer(limit);

  const header = new Int32Array(buffer, 0, HEADER_BYTES / 4);
  new Uint8Array(buffer, HEADER_BYTES).set(encoded);
  header[LENGTH] = encoded.length;
  header[MARK] = MARK_VALUE;
  return attach<T>(buffer);
};

/** Opens the value behind a buffer that `createShared` made, usually in another thread. */
export const attachShared = <T>(buffer: SharedArrayBuffer): Shared<T> => {
  if (!isShared(buffer) || buffer.byteLength < HEADER_BYTES || new Int32Array(buffer, 0, 4)[MARK] !== MARK_VALUE) {
    throw new TypeError('multithread-object: attachShared() takes the buffer of a value made by createShared()');
  }
  return attach<T>(buffer);
};
