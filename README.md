# multithread-object

[![CI](https://github.com/finom/multithread-object/actions/workflows/ci.yml/badge.svg)](https://github.com/finom/multithread-object/actions/workflows/ci.yml) [![npm version](https://img.shields.io/npm/v/multithread-object.svg?color=brightgreen)](https://www.npmjs.com/package/multithread-object) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/finom/multithread-object/badge)](https://scorecard.dev/viewer/?uri=github.com/finom/multithread-object) [![OpenSSF Best Practices](https://www.bestpractices.dev/projects/17952/badge)](https://www.bestpractices.dev/projects/17952)

An experimental library that lets every thread read and change one JSON object: web workers in a browser, worker threads in Node. The code gets significantly simpler, because threads stop sending the object back and forth.

For small objects it is as fast as `postMessage`. The time grows in a straight line with the size of the object, as it does with `postMessage`, about 1.5 times steeper.

![With postMessage and onmessage every thread has its own copy of the object. With multithread-object every thread reads and changes the same one.](images/one-object.svg)

```ts
type State = { count: number };

// main thread
const shared = createShared<State>({ count: 0 });
worker.postMessage(shared.buffer); // once

// worker
const shared = attachShared<State>(buffer);
shared.update((data) => {
  data.count += 1; // data is State
});

// any thread, any time
shared.get(); // { count: 1 }, typed as read-only State
```

No dependencies.

```bash
npm install multithread-object
```

## API

- `createShared<T>(value, { maxBytes })`: a JSON value in shared memory. `maxBytes` is its top size, 16 MiB by default.
- `attachShared<T>(buffer)`: the same value in another thread.
- `get(): DeepReadonly<T>`: the current value, frozen. Takes no lock.
- `set(value: T)`: replaces it.
- `update(change: (data: T) => T | void)`: changes it while no other thread can. Change `data` in place or return a new value.
- `updateAsync(change)`: the same without blocking the thread.
- `version`: grows by one with every change.

## In a browser

Workers need no headers, but `SharedArrayBuffer` does. A browser gives it only to a page whose server sends these two:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

In workers use `update()`. On the page's main thread use `updateAsync()`: a browser forbids that thread to wait, so `update()` throws there when a worker holds the lock.

## Speed

![Time for one change to reach another thread, by JSON size, in Node and in Chrome: this library against one postMessage. About the same up to 10 KB, about 1.5 times slower from 1 MB to 100 MB.](images/speed.svg)

`npm run bench` measures both on your computer.

## How it works

A simplified version of [src/index.ts](src/index.ts).

### The buffer

A `SharedArrayBuffer` is a block of bytes that several threads see at the same time. It can hold only numbers, so the value is stored as JSON text after four numbers of bookkeeping:

```ts
const buffer = new SharedArrayBuffer(1024, { maxByteLength: 16 * 1024 * 1024 });
const cells = new Int32Array(buffer, 0, 4); // lock, sequence, length, mark
const bytes = new Uint8Array(buffer, 16); // the JSON as UTF-8

const LOCK = 0;
const SEQUENCE = 1;
const LENGTH = 2;
```

### The lock

`Atomics.compareExchange` changes a number in a single step that no other thread can get in the middle of. Of two threads that run it at once, only one sees the 0. `Atomics.wait` puts a thread to sleep, and `Atomics.notify` wakes it.

```ts
function lock() {
  // 0 -> 1 in one step; anything else means another thread has it
  while (Atomics.compareExchange(cells, LOCK, 0, 1) !== 0) {
    Atomics.wait(cells, LOCK, 1); // sleep while the cell holds 1
  }
}

function unlock() {
  Atomics.store(cells, LOCK, 0);
  Atomics.notify(cells, LOCK, 1); // wake one sleeping thread
}
```

### A write

The sequence number is odd while the bytes are being written. When the value does not fit, the buffer grows first.

```ts
function write(value: unknown) {
  const json = new TextEncoder().encode(JSON.stringify(value));
  if (16 + json.length > buffer.byteLength) buffer.grow(16 + json.length);
  Atomics.add(cells, SEQUENCE, 1); // odd: a write is going on
  bytes.set(json);
  Atomics.store(cells, LENGTH, json.length);
  Atomics.add(cells, SEQUENCE, 1); // even: done
}
```

### A read

A read takes no lock. It copies the bytes and checks the sequence number before and after. If a write got in the way, it copies again.

```ts
function read<T>(): T {
  for (;;) {
    const before = Atomics.load(cells, SEQUENCE);
    const copy = bytes.slice(0, Atomics.load(cells, LENGTH));
    const after = Atomics.load(cells, SEQUENCE);
    if (before === after && before % 2 === 0) return JSON.parse(new TextDecoder().decode(copy));
  }
}
```

### An update

```ts
function update<T>(change: (data: T) => void) {
  lock();
  const data = read<T>();
  change(data);
  write(data);
  unlock();
}
```

## Limits

- JSON only: a `Date` comes back as text; `undefined` and functions are dropped.
- What `get()` returns is frozen. To change the value, use `set` or `update`.
- A thread killed inside `set` or `update` keeps the lock forever.
- The memory grows with the value and is not given back when the value gets smaller (a `SharedArrayBuffer` cannot shrink).

## License

[MIT](LICENSE)
