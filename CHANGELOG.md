# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-10

### Added

- `createShared(value, { maxBytes })` puts a JSON value into shared memory that grows with the value, and `attachShared(buffer)` opens it in another thread.
- `get()` reads without a lock and gives a frozen value. `set(value)` and `update(change)` change the value under a lock, so no update is lost.
- `updateAsync(change)` waits for the lock without blocking the thread, for the main thread of a browser.
- `version` and `byteLength`.
