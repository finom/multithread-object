# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] - 2026-12-13

### Changed

- README: the Node and browser examples show only how the buffer reaches the worker.

## [0.2.0] - 2026-12-13

### Added

- `release(owner)` frees the lock of a thread that was terminated inside `set`, `update` or `updateAsync`. Before, every later change waited forever.
- `owner`: a number that names a thread as the holder of the lock. Pass it to `createShared` or `attachShared` (in Node, `threadId`), or let the handle take one; read it from `handle.owner`.

### Changed

- A new value is written beside the old one, so a thread killed in the middle of a write leaves a whole value, and `get()` never waits for a write.
- The JSON may take up to half of `maxBytes`. Before, it could take all of it.
- Every thread that shares a buffer needs the same version of the library: a buffer made by 0.1.0 is refused.

## [0.1.0] - 2026-12-10

### Added

- `createShared(value, { maxBytes })` puts a JSON value into shared memory that grows with the value, and `attachShared(buffer)` opens it in another thread.
- `get()` reads without a lock and gives a frozen value. `set(value)` and `update(change)` change the value under a lock, so no update is lost.
- `updateAsync(change)` waits for the lock without blocking the thread, for the main thread of a browser.
- `version` and `byteLength`.
