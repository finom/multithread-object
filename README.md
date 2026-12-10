# shared-object

[![CI](https://github.com/finom/shared-object/actions/workflows/ci.yml/badge.svg)](https://github.com/finom/shared-object/actions/workflows/ci.yml) [![npm version](https://img.shields.io/npm/v/shared-object.svg?color=brightgreen)](https://www.npmjs.com/package/shared-object) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/finom/shared-object/badge)](https://scorecard.dev/viewer/?uri=github.com/finom/shared-object)

One JSON object that every thread reads and changes.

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

Works in Node and in browsers and has no dependencies.

```bash
npm install shared-object
```

## API

- `createShared(value, { maxBytes })`: a JSON value in shared memory. `maxBytes` is its top size, 16 MiB by default.
- `attachShared(buffer)`: the same value in another thread.
- `get()`: the current value. Takes no lock.
- `set(value)`: replaces it.
- `update(change)`: changes it while no other thread can. Change `data` in place or return a new value.
- `updateAsync(change)`: the same without blocking the thread.
- `version`: grows by one with every change.

## In a browser

The server must send two headers:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

On the main thread use `updateAsync()`. `update()` throws there when a worker holds the lock.

## Speed

One change in one thread, read in another, against `postMessage` there and back. Node 24, Apple M4 Pro.

| JSON size | shared-object | `postMessage` |
| --------- | ------------- | ------------- |
| 150 bytes | 0.002 ms      | 0.012 ms      |
| 1 KB      | 0.009 ms      | 0.032 ms      |
| 10 KB     | 0.073 ms      | 0.19 ms       |
| 100 KB    | 0.72 ms       | 1.6 ms        |
| 1 MB      | 7.0 ms        | 16 ms         |

## How it works

A `SharedArrayBuffer` is a block of bytes that several threads see at the same time. It can hold only numbers, so the value is stored as JSON text:

| Bytes    | What is there                                        |
| -------- | ---------------------------------------------------- |
| 0 to 3   | the lock: 0 free, 1 taken, 2 taken and someone waits |
| 4 to 7   | the sequence number: odd while a write is going on   |
| 8 to 11  | the length of the JSON                               |
| 12 to 15 | a mark of this library                               |
| 16 on    | the JSON as UTF-8                                    |

`Atomics` does two things with such memory. It changes one number in a single step that no other thread can get in the middle of: `Atomics.compareExchange(cells, 0, 0, 1)` means "if cell 0 holds 0, put 1 there", and of two threads that run it at once only one succeeds. And it lets a thread sleep (`Atomics.wait`) until another wakes it (`Atomics.notify`).

`update`:

1. Takes the lock with `Atomics.compareExchange`, or sleeps in `Atomics.wait` until it is free.
2. Parses the JSON and runs your function on it.
3. Makes the sequence number odd, writes the new JSON, makes the number even.
4. Frees the lock and wakes one sleeping thread.

`get` takes no lock. It reads the sequence number, copies the bytes and reads the number again. If the number was odd or changed, a write got in the way, and it copies again.

When a value does not fit, the buffer grows with `buffer.grow()`.

## Limits

- JSON only: a `Date` comes back as text; `undefined` and functions are dropped.
- Treat what `get()` returns as read-only.
- A thread killed inside `set` or `update` keeps the lock forever.
- The memory only grows. A smaller value does not give it back.

## License

[MIT](LICENSE)
