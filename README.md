# shared-object

[![CI](https://github.com/finom/shared-object/actions/workflows/ci.yml/badge.svg)](https://github.com/finom/shared-object/actions/workflows/ci.yml) [![npm version](https://img.shields.io/npm/v/shared-object.svg?color=brightgreen)](https://www.npmjs.com/package/shared-object) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/finom/shared-object/badge)](https://scorecard.dev/viewer/?uri=github.com/finom/shared-object)

One JSON object shared between threads, without sending it.

![With postMessage every thread has its own copy of the object. With shared-object every thread reads and changes the same one.](images/one-object.svg)

```ts
// main thread
const shared = createShared({ count: 0 });
worker.postMessage(shared.buffer); // once

// worker
const shared = attachShared(buffer);
shared.update((data) => {
  data.count += 1;
});

// any thread, any time
shared.get(); // { count: 1 }
```

It works in Node and in browsers, with no dependencies.

## Install

```bash
npm install shared-object
```

## Use

```ts
import { attachShared, createShared } from 'shared-object';
```

- `createShared(value, { maxBytes })` puts a JSON value into shared memory. `maxBytes` is the most it may ever take, 16 MiB by default. Memory is used only as the value grows.
- `attachShared(buffer)` opens the same value in another thread.
- `get()` gives the current value. It never waits.
- `set(value)` replaces it.
- `update(change)` changes it while no other thread can. Change `data` in place or return a new value.
- `updateAsync(change)` does the same without blocking the thread. `change` may be async.
- `version` grows by one with every change. `byteLength` is the size of the stored JSON.

Updates from many threads are never lost: 8 threads adding to one counter 2,000 times each end at exactly 16,000.

## In a browser

A page gets shared memory only when the server sends two headers:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

A browser forbids its main thread to block. So on the main thread `get()` always works, and `update()` works while no worker holds the lock. If one does, `update()` throws and tells you to use `updateAsync()`, which waits without freezing the page. Workers can use either.

## How fast

Node 24, Apple M4 Pro, one worker. "A change seen by another thread" is an `update` in one thread and a `get` in another. The `postMessage` column sends the same object to a worker and back with one field changed.

| Size of the JSON | A change seen by another thread | `postMessage` there and back | `get` when nothing changed |
| ---------------- | ------------------------------- | ---------------------------- | -------------------------- |
| 150 bytes        | 0.002 ms                        | 0.012 ms                     | 0.00001 ms                 |
| 1 KB             | 0.009 ms                        | 0.033 ms                     | 0.00001 ms                 |
| 10 KB            | 0.075 ms                        | 0.19 ms                      | 0.00001 ms                 |
| 100 KB           | 0.71 ms                         | 1.6 ms                       | 0.00001 ms                 |
| 1 MB             | 7.0 ms                          | 16 ms                        | 0.00001 ms                 |

Every change writes the whole value as JSON and every first read after a change parses it, so the cost grows with the size. A small object that several threads change at once takes about 700,000 updates per second in total.

`npm run bench` measures it on your computer.

## Limits

- The value is JSON. A `Date` comes back as text, and `undefined`, functions and class instances do not survive.
- Treat what `get()` returns as read-only. To change the value, use `set` or `update`.
- A thread that dies inside `update` keeps the lock, and the other threads wait for it forever.
- Shared memory grows and never shrinks. A smaller value takes less of it, but the memory stays.

## How it works

The buffer starts with four numbers: a lock, a sequence number, the length of the JSON and a mark. The JSON follows as UTF-8.

`update` takes the lock with `Atomics.compareExchange` and sleeps in `Atomics.wait` until it is free (`Atomics.waitAsync` in `updateAsync`). A writer makes the sequence number odd, writes, and makes it even again. `get` takes no lock: it copies the bytes and reads the sequence number before and after. If the number was odd or changed, the read overlapped a write and is done again. That is why `get` works on a browser's main thread.

When a value does not fit, the buffer grows (`SharedArrayBuffer.prototype.grow`), and every thread sees the new size.

## Where it comes from

In 2020 I tried this in a test of [elegant-threading](https://github.com/finom/elegant-threading/blob/master/test/experiments.spec.js) and left it there, for two reasons: the size of the memory had to be known in advance, and nobody knew what the JSON round trip would cost. Shared memory can grow since 2024, and the table above answers the second question.

## License

[MIT](LICENSE)
