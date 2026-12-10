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

Works in Node and in browsers. No dependencies.

## Install

```bash
npm install shared-object
```

## Use

```ts
import { attachShared, createShared } from 'shared-object';
```

- `createShared(value, { maxBytes })` puts a JSON value into shared memory. `maxBytes` is the most it may ever take, 16 MiB by default. The memory grows with the value.
- `attachShared(buffer)` opens the same value in another thread.
- `get()` gives the current value. It takes no lock.
- `set(value)` replaces it.
- `update(change)` changes it while no other thread can. Change `data` in place or return a new value.
- `updateAsync(change)` does the same without blocking the thread. `change` may be async.
- `version` grows by one with every change. `byteLength` is the size of the stored JSON.

No update gets lost. In the tests 9 threads add to one counter 2,000 times each, and it ends at exactly 18,000.

## In a browser

A page gets shared memory only when the server sends two headers:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

A browser forbids its main thread to sleep. There `get()` always works, and `update()` works while no worker holds the lock. If one does, `update()` throws and tells you to use `updateAsync()`, which waits without freezing the page.

## How fast

Node 24, Apple M4 Pro, one worker. "A change seen by another thread" is an `update` in one thread and a `get` in another. The `postMessage` column sends the same object to a worker and back with one field changed.

| Size of the JSON | A change seen by another thread | `postMessage` there and back | `get` when nothing changed |
| ---------------- | ------------------------------- | ---------------------------- | -------------------------- |
| 150 bytes        | 0.002 ms                        | 0.012 ms                     | 0.00001 ms                 |
| 1 KB             | 0.009 ms                        | 0.032 ms                     | 0.00001 ms                 |
| 10 KB            | 0.073 ms                        | 0.19 ms                      | 0.00001 ms                 |
| 100 KB           | 0.72 ms                         | 1.6 ms                       | 0.00001 ms                 |
| 1 MB             | 7.0 ms                          | 16 ms                        | 0.00001 ms                 |

Every change writes the whole value as JSON, and the first read after a change parses it, so the cost grows with the size. Several threads changing one small object get through 600,000 to 800,000 updates per second in total.

`npm run bench` measures it on your computer.

## How it works

### The buffer

A normal object lives in one thread. `postMessage` gives the other thread a copy. A `SharedArrayBuffer` is different: it is a block of raw bytes that several threads see at the same time. A byte written by one thread is there for all of them.

Raw bytes hold numbers, not objects, so the value is stored as JSON text. The buffer looks like this:

| Bytes    | What is there                                        |
| -------- | ---------------------------------------------------- |
| 0 to 3   | the lock: 0 free, 1 taken, 2 taken and someone waits |
| 4 to 7   | the sequence number: odd while a write is going on   |
| 8 to 11  | the length of the JSON                               |
| 12 to 15 | a mark that says this library made the buffer        |
| 16 on    | the JSON as UTF-8                                    |

When a value does not fit, the buffer grows (`buffer.grow()`), and every thread sees the new size.

### Atomics

Two threads writing the same bytes at once would spoil each other's work. `Atomics` is the built-in tool against that. It does two things.

It changes one number in shared memory as a single step that no other thread can get in the middle of. `Atomics.compareExchange(cells, 0, 0, 1)` means "if cell 0 holds 0, put 1 there, and tell me what it held". When two threads run it at the same moment, only one of them sees the 0. That thread has the lock.

It also lets a thread sleep and be woken. `Atomics.wait` puts the thread to sleep on a cell, and `Atomics.notify` from another thread wakes it. `Atomics.waitAsync` is the same wait as a promise, for threads that may not sleep.

### A change

```ts
shared.update((data) => {
  data.count += 1;
});
```

1. Take the lock with `Atomics.compareExchange`. If another thread has it, sleep in `Atomics.wait` until that thread lets go.
2. Read the JSON and parse it.
3. Run your function on the parsed value.
4. Make the sequence number odd, write the new JSON, make the number even again.
5. Free the lock and wake one sleeping thread with `Atomics.notify`.

Only one thread at a time is between steps 1 and 5, so no update gets lost.

### A read

`get()` takes no lock. It reads the sequence number, copies the bytes, and reads the number again. An odd number, or two different numbers, mean a write was going on during the copy, so the copy is thrown away and made again. A read can therefore never block for the lock, which is what lets it run on a browser's main thread.

The parsed value is kept until the sequence number changes, so reading an unchanged value costs almost nothing.

## Limits

- The value is JSON. A `Date` comes back as text, and `undefined`, functions and class instances do not survive.
- Treat what `get()` returns as read-only. To change the value, use `set` or `update`.
- A thread that is killed inside `set` or `update` keeps the lock, and the other threads wait for it forever. If it died in the middle of the write, reads wait too.
- While a thread is inside its own `updateAsync`, a `set` or `update` of the same object in that thread throws: it would wait for itself. A second `updateAsync` started from inside the first never finishes, for the same reason.
- Shared memory grows and never shrinks. An engine that cannot grow shared memory takes all of `maxBytes` at the start.

## Where it comes from

I wrote the first version in 2020, as an experiment in the tests of [elegant-threading](https://github.com/finom/elegant-threading/blob/master/test/experiments.spec.js). I dropped it because the memory size had to be picked up front, and because writing and parsing JSON on every change looked too slow. Since 2024 shared memory can grow, and the JSON turned out faster than `postMessage`.

## License

[MIT](LICENSE)
