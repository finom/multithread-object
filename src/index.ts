// One JSON value in shared memory. Every thread that holds the buffer reads and changes the same value.
//
// Layout of the buffer:
//   cell 0   lock: 0 free; otherwise the owner's number plus one, shifted left by one bit, and the low bit
//            says that someone waits. The owner is in the same cell as the lock, so a thread killed at any
//            moment leaves a lock that says whose it was.
//   cell 1   sequence: grows by one when a write starts to switch to the new text and by one more when it
//            is done, so it is odd in between
//   cell 2   length of the JSON text in bytes
//   cell 3   a mark that says the buffer was made by this library
//   cell 4   where the JSON text starts, counted from the end of the header
//   cell 5   where the text of the write going on starts
//   cell 6   length of the text of the write going on
//   cell 7   how many handles took an owner number by themselves
//   byte 32  the JSON text as UTF-8
// Cells are 32-bit integers.
//
// A write never touches the bytes of the current text: it puts the new text beside it, notes where (cells 5
// and 6), makes the sequence odd, switches cells 4 and 2 over, and makes the sequence even. A thread killed
// before the sequence is odd changed nothing; one killed after it left a whole new text and a note of where
// it is. So a reader never waits (with an odd sequence it reads by the note), and `release` can finish the
// switch for a dead thread.

const LOCK = 0;
const SEQUENCE = 1;
const LENGTH = 2;
const MARK = 3;
const OFFSET = 4;
const NEXT_OFFSET = 5;
const NEXT_LENGTH = 6;
const OWNERS = 7;
const HEADER_BYTES = 32;
const MARK_VALUE = 0x534f4232; // "SOB2"

const FREE = 0;
const WAITED = 1;
// Owner numbers a caller may give; the ones handles take by themselves start right after.
const OWNER_LIMIT = 2 ** 29;

const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const MIN_BYTES = 1024;

export interface SharedOptions {
  /**
   * The most memory the value may ever take, in bytes. Memory is used only as the value grows. A new value is
   * written beside the old one, so the JSON itself may be up to half of this. Default 16 MiB.
   */
  maxBytes?: number;
  /** See `AttachOptions.owner`. */
  owner?: number;
}

export interface AttachOptions {
  /**
   * A number that names this thread as the holder of the lock, for `release`: a whole number from 0 to
   * 536,870,911 that no other thread uses, such as `threadId` in Node. Without it the handle takes a free one.
   */
  owner?: number;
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
  /**
   * Frees the lock that a thread took and can never give back, because it was terminated in the middle of a
   * change. `owner` is that thread's `owner` number. Returns `true` if the thread held the lock. A change it did
   * not finish writing is dropped; one it had finished writing stays. Call it only for a thread that is gone:
   * the lock of a running thread would be taken from under it.
   */
  release(owner: number): boolean;
  /** The number that names this handle as the holder of the lock: the one given, or the one it took. */
  readonly owner: number;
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

const checkOwner = (owner: unknown): void => {
  if (!Number.isInteger(owner) || (owner as number) < 0 || (owner as number) >= OWNER_LIMIT) {
    throw new RangeError(`multithread-object: owner must be a whole number from 0 to ${OWNER_LIMIT - 1}`);
  }
};

const attach = <T>(buffer: SharedArrayBuffer, given: number | undefined): Shared<T> => {
  const header = new Int32Array(buffer, 0, HEADER_BYTES / 4);
  const owner = given ?? OWNER_LIMIT + ((Atomics.add(header, OWNERS, 1) >>> 0) % (OWNER_LIMIT - 1));
  // What the lock cell holds while this handle has the lock and nobody waits.
  const mine = (owner + 1) << 1;
  // The longest text there is always room for: half of what the buffer may grow to.
  const half = ((buffer.growable ? buffer.maxByteLength : buffer.byteLength) - HEADER_BYTES) >> 1;
  // No length given, so the view follows the buffer as it grows.
  const bytes = new Uint8Array(buffer, HEADER_BYTES);

  // The last value this thread parsed, and the sequence it belongs to.
  let cache: DeepReadonly<T>;
  let cachedAt = -1;
  let cached = false;

  /** Brings `cache` up to date without the lock. A read that overlaps a write is thrown away and done again. */
  const refresh = (): void => {
    for (;;) {
      const before = Atomics.load(header, SEQUENCE);
      if (cached && before === cachedAt) return;
      // With an odd sequence the new text is whole and the switch to it is going on: read it by the note.
      const switching = before & 1;
      const offset = Atomics.load(header, switching ? NEXT_OFFSET : OFFSET);
      const copy = bytes.slice(offset, offset + Atomics.load(header, switching ? NEXT_LENGTH : LENGTH));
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
    const offset = Atomics.load(header, OFFSET);
    let same = encoded.length === length;
    for (let i = 0; same && i < length; i += 1) same = bytes[offset + i] === encoded[i];
    if (same) return;

    if (encoded.length > half) {
      throw new RangeError(
        `multithread-object: the value is ${encoded.length} bytes of JSON and the limit is ${half}; create it with a larger maxBytes`
      );
    }
    // Beside the current text: before it if there is room, else right after it, else in the second half.
    // The current text always ends in the first half or starts the second one, so one of the three fits.
    let place = 0;
    if (encoded.length > offset) place = offset + length + encoded.length <= half ? offset + length : half;
    const needed = HEADER_BYTES + place + encoded.length;
    if (needed > buffer.byteLength) {
      buffer.grow(Math.min(buffer.maxByteLength, wholeCells(Math.max(needed, buffer.byteLength * 2))));
    }
    bytes.set(encoded, place);
    Atomics.store(header, NEXT_OFFSET, place);
    Atomics.store(header, NEXT_LENGTH, encoded.length);
    cached = false;
    Atomics.add(header, SEQUENCE, 1);
    finish();
  };

  /** Ends a write whose text is in place and whose sequence is odd. The caller holds the lock. */
  const finish = (): void => {
    Atomics.store(header, OFFSET, Atomics.load(header, NEXT_OFFSET));
    Atomics.store(header, LENGTH, Atomics.load(header, NEXT_LENGTH));
    Atomics.add(header, SEQUENCE, 1);
  };

  const unlock = (): void => {
    held.delete(buffer);
    if (Atomics.exchange(header, LOCK, FREE) & WAITED) Atomics.notify(header, LOCK, 1);
  };

  /**
   * One try to take the lock. `want` is `mine`, with the waiting bit once this thread has waited, since others
   * may wait still. Returns 0 with the lock taken; otherwise what the lock cell holds, waiting bit set, to wait on.
   */
  const tryLock = (want: number): number => {
    for (;;) {
      const state = Atomics.compareExchange(header, LOCK, FREE, want);
      if (state === FREE) return FREE;
      if (state & WAITED) return state;
      if (Atomics.compareExchange(header, LOCK, state, state | WAITED) === state) return state | WAITED;
    }
  };

  const lock = (): void => {
    if (held.has(buffer)) {
      throw new Error(
        'multithread-object: this thread is in the middle of a change of this object; set() or update() now would wait forever'
      );
    }
    let state = tryLock(mine);
    while (state !== FREE) {
      try {
        Atomics.wait(header, LOCK, state, asyncWaiters > 0 ? 1 : Infinity);
      } catch {
        throw new Error(
          'multithread-object: another thread holds the lock and this thread may not block; use updateAsync() here'
        );
      }
      state = tryLock(mine | WAITED);
    }
    held.add(buffer);
  };

  const lockAsync = async (): Promise<void> => {
    let state = tryLock(mine);
    while (state !== FREE) {
      if (typeof Atomics.waitAsync === 'function') {
        const waiting = Atomics.waitAsync(header, LOCK, state);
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
      state = tryLock(mine | WAITED);
    }
    held.add(buffer);
  };

  const release: Shared<T>['release'] = (dead) => {
    checkOwner(dead);
    if (dead === owner)
      throw new Error('multithread-object: release() takes the owner of another thread, one that is gone');
    for (;;) {
      const state = Atomics.load(header, LOCK);
      if (state >> 1 !== dead + 1) return false;
      // The lock goes over to this thread in one step, so two threads cannot both clean up after the dead one.
      if (Atomics.compareExchange(header, LOCK, state, mine | WAITED) === state) break;
    }
    held.add(buffer);
    try {
      if (Atomics.load(header, SEQUENCE) & 1) finish();
    } finally {
      unlock();
    }
    return true;
  };

  const get = (): DeepReadonly<T> => {
    refresh();
    return cache;
  };

  /** A parsed copy of its own for a change to work on. The caller holds the lock, so the bytes stand still. */
  const take = (): T => {
    const offset = Atomics.load(header, OFFSET);
    return JSON.parse(decoder.decode(bytes.slice(offset, offset + Atomics.load(header, LENGTH))));
  };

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
    release,
    owner,
    get version() {
      return (Atomics.load(header, SEQUENCE) + 1) >>> 1;
    },
    get byteLength() {
      return Atomics.load(header, LENGTH);
    },
  };
};

/** Puts a JSON value into new shared memory. Send `.buffer` to other threads. */
export const createShared = <T>(initial: T, { maxBytes = DEFAULT_MAX_BYTES, owner }: SharedOptions = {}): Shared<T> => {
  if (typeof SharedArrayBuffer === 'undefined') {
    throw new Error(
      'multithread-object: SharedArrayBuffer is not available here; a web page needs cross-origin isolation for it'
    );
  }
  if (!Number.isInteger(maxBytes) || maxBytes < HEADER_BYTES + 8) {
    throw new RangeError('multithread-object: maxBytes must be a whole number of bytes, 40 or more');
  }
  if (owner !== undefined) checkOwner(owner);
  const encoded = encode(initial);
  const limit = Math.floor(maxBytes / 4) * 4;
  const needed = HEADER_BYTES + encoded.length;
  const half = (limit - HEADER_BYTES) >> 1;
  if (encoded.length > half) {
    throw new RangeError(
      `multithread-object: the value is ${encoded.length} bytes of JSON and maxBytes ${maxBytes} leaves room for ${half}`
    );
  }
  const size = Math.min(limit, wholeCells(Math.max(needed, MIN_BYTES)));
  let buffer = new SharedArrayBuffer(size, { maxByteLength: limit });
  // An engine that cannot grow shared memory gets all of it at once.
  if (!buffer.growable && size < limit) buffer = new SharedArrayBuffer(limit);

  const header = new Int32Array(buffer, 0, HEADER_BYTES / 4);
  new Uint8Array(buffer, HEADER_BYTES).set(encoded);
  header[LENGTH] = encoded.length;
  header[MARK] = MARK_VALUE;
  return attach<T>(buffer, owner);
};

/** Opens the value behind a buffer that `createShared` made, usually in another thread. */
export const attachShared = <T>(buffer: SharedArrayBuffer, { owner }: AttachOptions = {}): Shared<T> => {
  if (!isShared(buffer) || buffer.byteLength < HEADER_BYTES || new Int32Array(buffer, 0, 4)[MARK] !== MARK_VALUE) {
    throw new TypeError(
      'multithread-object: attachShared() takes the buffer of a value made by createShared() of the same version'
    );
  }
  if (owner !== undefined) checkOwner(owner);
  return attach<T>(buffer, owner);
};
