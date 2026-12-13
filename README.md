# multithread-object

[![CI](https://github.com/finom/multithread-object/actions/workflows/ci.yml/badge.svg)](https://github.com/finom/multithread-object/actions/workflows/ci.yml) [![npm version](https://img.shields.io/npm/v/multithread-object.svg?color=brightgreen)](https://www.npmjs.com/package/multithread-object) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/finom/multithread-object/badge)](https://scorecard.dev/viewer/?uri=github.com/finom/multithread-object) [![OpenSSF Best Practices](https://www.bestpractices.dev/projects/17952/badge)](https://www.bestpractices.dev/projects/17952)

An experimental library that lets every thread read and change one JSON object: web workers in a browser, worker threads in Node. The code gets simpler, because threads stop sending the object back and forth.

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

## In Node

Four workers add to one counter. They all change the same object, so nothing is sent between the threads.

```js
// main.js
import { Worker } from 'node:worker_threads';
import { createShared } from 'multithread-object';

const shared = createShared({ count: 0 });

const workers = [1, 2, 3, 4].map(
  () => new Worker(new URL('./worker.js', import.meta.url), { workerData: shared.buffer })
);
await Promise.all(workers.map((worker) => new Promise((done) => worker.on('exit', done))));

console.log(shared.get()); // { count: 4000 }
```

```js
// worker.js
import { workerData } from 'node:worker_threads';
import { attachShared } from 'multithread-object';

const shared = attachShared(workerData);

for (let i = 0; i < 1000; i += 1) {
  shared.update((data) => {
    data.count += 1;
  });
}
```

## In a browser

The same with a web worker. The buffer goes to the worker in one message.

```js
// page.js
import { createShared } from 'multithread-object';

const shared = createShared({ count: 0 });

// on the page itself, change the value with updateAsync
await shared.updateAsync((data) => {
  data.count += 1;
});

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
worker.postMessage(shared.buffer);
worker.onmessage = () => console.log(shared.get()); // { count: 1001 }
```

```js
// worker.js
import { attachShared } from 'multithread-object';

self.onmessage = (event) => {
  const shared = attachShared(event.data);

  for (let i = 0; i < 1000; i += 1) {
    shared.update((data) => {
      data.count += 1;
    });
  }
  self.postMessage('done');
};
```

Two things a browser asks for:

- The server must send these two headers, or the page gets no `SharedArrayBuffer`:

  ```
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  ```

- A page may not wait for a lock, so on the page use `updateAsync()`. In workers use `update()`.

## API

- `createShared<T>(value, { maxBytes, owner })`: a JSON value in shared memory. `maxBytes` is the most memory it may take, 16 MiB by default; the JSON itself may be up to half of that.
- `attachShared<T>(buffer, { owner })`: the same value in another thread. `owner` is a number that names the thread, for `release`.
- `get(): DeepReadonly<T>`: the current value, frozen. Takes no lock.
- `set(value: T)`: replaces it.
- `update(change: (data: T) => T | void)`: changes it while no other thread can. Change `data` in place or return a new value.
- `updateAsync(change)`: the same without blocking the thread.
- `release(owner): boolean`: frees the lock of a thread that was terminated inside a change.
- `owner`: the number of this handle, given or taken by itself.
- `version`: grows by one with every change.

## A terminated worker

`worker.terminate()` can stop a worker inside `update()`. It never gives the lock back, so every later change waits forever. Name each worker with a number and free its lock when it is gone:

```ts
// worker.ts
import { threadId, workerData } from 'node:worker_threads';

const shared = attachShared<State>(workerData, { owner: threadId });
```

```ts
// main.ts
const worker = new Worker(new URL('./worker.js', import.meta.url), { workerData: shared.buffer });
const owner = worker.threadId; // it turns into -1 after the exit
worker.on('exit', () => shared.release(owner));
```

A browser has no thread numbers and no exit event: pick the numbers yourself and call `release` after `worker.terminate()`.

The value is never left half-written: a change the worker did not finish is dropped, and `get()` keeps answering the whole time. Call `release` only for a thread that is gone.

## Speed

![Time for one change to reach another thread, by JSON size, in Node and in Chrome: this library against one postMessage. About the same up to 10 KB, about 1.5 times slower from 1 MB to 100 MB.](images/speed.svg)

`npm run bench` measures both on your computer.

## How it works

A simplified version of [src/index.ts](src/index.ts).

### The buffer

A `SharedArrayBuffer` is a block of bytes that several threads see at the same time. It can hold only numbers, so the value is stored as JSON text after a few numbers of bookkeeping:

```ts
const buffer = new SharedArrayBuffer(1024, { maxByteLength: 16 * 1024 * 1024 });
const cells = new Int32Array(buffer, 0, 4); // lock, sequence, length, start
const bytes = new Uint8Array(buffer, 16); // the JSON as UTF-8

const LOCK = 0;
const SEQUENCE = 1;
const LENGTH = 2;
const START = 3;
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

A write does not touch the current text. It puts the new text beside it and then switches over; the sequence number is odd during the switch. A thread killed in the middle leaves either the whole old value or the whole new one. When the new text does not fit, the buffer grows first.

```ts
function write(value: unknown) {
  const json = new TextEncoder().encode(JSON.stringify(value));
  const start = Atomics.load(cells, START);
  // before the current text if there is room, else after it
  const place = json.length <= start ? 0 : start + Atomics.load(cells, LENGTH);
  if (16 + place + json.length > buffer.byteLength) buffer.grow(16 + place + json.length);
  bytes.set(json, place);
  Atomics.add(cells, SEQUENCE, 1); // odd: switching over
  Atomics.store(cells, START, place);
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
    const start = Atomics.load(cells, START);
    const copy = bytes.slice(start, start + Atomics.load(cells, LENGTH));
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
- A thread killed inside `set` or `update` keeps the lock until `release` is called for it.
- The JSON may take up to half of `maxBytes`: a new value is written beside the old one.
- The memory grows with the value and is not given back when the value gets smaller (a `SharedArrayBuffer` cannot shrink).

## License

[MIT](LICENSE)
