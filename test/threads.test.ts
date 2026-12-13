import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { createShared } from '../dist/index.js';

const file = new URL('./workers/worker.mjs', import.meta.url);

/** Starts a worker and resolves with its messages when it says "done". */
const run = (workerData: Record<string, unknown>) =>
  new Promise<unknown[]>((resolve, reject) => {
    const messages: unknown[] = [];
    const worker = new Worker(file, { workerData });
    worker.on('message', (message) => {
      if (message === 'done') resolve(messages);
      else messages.push(message);
    });
    worker.on('error', reject);
  });

/** A gate the workers wait at, so they all start at the same moment. Cell 1 is a stop sign. */
const gate = () => {
  const start = new SharedArrayBuffer(8);
  const cells = new Int32Array(start);
  return {
    start,
    open: () => {
      Atomics.store(cells, 0, 1);
      Atomics.notify(cells, 0);
    },
    stop: () => {
      Atomics.store(cells, 1, 1);
      Atomics.notify(cells, 1);
    },
  };
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('8 threads add to one counter 2000 times each and not one update is lost', async () => {
  const shared = createShared({ count: 0, by: {} as Record<string, number> });
  const { start, open } = gate();
  const workers = Array.from({ length: 8 }, (_, id) =>
    run({ job: 'count', buffer: shared.buffer, id, rounds: 2000, start })
  );
  await sleep(200);
  open();
  // the main thread takes part too
  for (let i = 0; i < 2000; i += 1) {
    shared.update((data) => {
      data.count += 1;
    });
  }
  await Promise.all(workers);
  const { count, by } = shared.get();
  assert.equal(count, 9 * 2000);
  assert.deepEqual(Object.values(by), Array(8).fill(2000));
  assert.equal(shared.version, 9 * 2000);
});

test('readers never see a half-written value while writers change its size and the memory grows', async () => {
  const shared = createShared({ writer: -1, size: 0, text: '' }, { maxBytes: 8 * 1024 * 1024 });
  const { start, open, stop } = gate();
  const readers = Array.from({ length: 3 }, () => run({ job: 'read', buffer: shared.buffer, start }));
  const writers = Array.from({ length: 3 }, (_, id) =>
    run({ job: 'grow', buffer: shared.buffer, id, rounds: 300, start })
  );
  await sleep(200);
  open();
  // the main thread reads too, without ever blocking
  let torn = 0;
  let reads = 0;
  const done = Promise.all(writers).then(stop);
  let finished = false;
  done.then(() => {
    finished = true;
  });
  while (!finished) {
    for (let i = 0; i < 200; i += 1) {
      const value = shared.get();
      reads += 1;
      if ([...value.text].length !== value.size) torn += 1;
    }
    await sleep(0);
  }
  const reports = (await Promise.all(readers)).map(
    ([report]) => report as { reads: number; torn: number; versions: number }
  );
  assert.equal(torn, 0);
  assert.ok(reads > 0);
  for (const report of reports) {
    assert.equal(report.torn, 0);
    // each reader saw many different values, so the reads did overlap the writes
    assert.ok(report.versions > 20, `versions seen: ${report.versions}`);
  }
  assert.ok(shared.buffer.byteLength > 200_000);
  assert.equal(shared.version, 900);
});

test('updateAsync from several threads loses nothing, also across an await inside the change', async () => {
  const shared = createShared({ count: 0 });
  const { start, open } = gate();
  const workers = Array.from({ length: 4 }, (_, id) =>
    run({ job: 'countAsync', buffer: shared.buffer, id, rounds: 500, start })
  );
  await sleep(200);
  open();
  for (let i = 0; i < 500; i += 1) {
    await shared.updateAsync((data) => {
      data.count += 1;
    });
  }
  await Promise.all(workers);
  assert.equal(shared.get().count, 5 * 500);
});

test('updateAsync still works on an engine without Atomics.waitAsync', async () => {
  const shared = createShared({ count: 0 });
  const { start, open } = gate();
  const workers = Array.from({ length: 3 }, (_, id) =>
    run({ job: 'countPolling', buffer: shared.buffer, id, rounds: 300, start })
  );
  await sleep(200);
  open();
  await Promise.all(workers);
  assert.equal(shared.get().count, 3 * 300);
});

test('while another thread holds the lock, get answers at once and updateAsync waits without blocking', async () => {
  const shared = createShared({ count: 7 });
  const { start, open, stop } = gate();
  open();
  const worker = new Worker(file, { workerData: { job: 'hold', buffer: shared.buffer, start } });
  const released = new Promise<void>((resolve) => worker.on('message', (message) => message === 'done' && resolve()));
  await new Promise<void>((resolve) => worker.on('message', (message) => message === 'holding' && resolve()));

  assert.deepEqual(shared.get(), { count: 7 });
  let changed = false;
  const waiting = shared.updateAsync((data) => {
    changed = true;
    return { count: data.count + 1 };
  });
  // the thread stays free while it waits: timers run, reads work
  await sleep(60);
  assert.equal(changed, false);
  assert.deepEqual(shared.get(), { count: 7 });

  stop();
  await waiting;
  await released;
  assert.deepEqual(shared.get(), { count: 8 });
});

test('a thread that may not block reads freely, is told to use updateAsync, and updateAsync works', async () => {
  const shared = createShared({ count: 7 });
  const { start, open, stop } = gate();
  open();
  const holder = new Worker(file, { workerData: { job: 'hold', buffer: shared.buffer, start } });
  await new Promise<void>((resolve) => holder.on('message', (message) => message === 'holding' && resolve()));

  const browser = run({ job: 'noBlocking', buffer: shared.buffer });
  await sleep(100);
  stop();
  const [report] = (await browser) as [{ read: unknown; error: string; after: unknown }];
  assert.deepEqual(report.read, { count: 7 });
  assert.match(report.error, /use updateAsync\(\)/);
  assert.deepEqual(report.after, { count: 8 });
  assert.deepEqual(shared.get(), { count: 9 });
});

test('a thread with an updateAsync waiting can still call update: nobody sleeps through the wake-up', async () => {
  const shared = createShared({ count: 0 });
  const worker = new Worker(file, { workerData: { job: 'holdFor', ms: 200, buffer: shared.buffer } });
  await new Promise<void>((resolve) => worker.on('message', (message) => message === 'holding' && resolve()));

  // both wait for the worker; the wake-up goes to the first, which cannot run while the second blocks the thread
  const later = shared.updateAsync((data) => {
    data.count += 100;
  });
  shared.update((data) => {
    data.count += 10;
  });
  await later;
  assert.deepEqual(shared.get(), { count: 110 });
});

test('threads that mix update and updateAsync all finish', async () => {
  const shared = createShared({ count: 0 });
  const { start, open } = gate();
  const workers = Array.from({ length: 4 }, (_, id) =>
    run({ job: 'countMixed', buffer: shared.buffer, id, rounds: 400, start })
  );
  await sleep(200);
  open();
  await Promise.all(workers);
  assert.equal(shared.get().count, 4 * 400 * 2);
});

/** Starts a named worker and resolves with it and its owner number once it says `word`. */
const named = (workerData: Record<string, unknown>, word: string) =>
  new Promise<{ worker: Worker; owner: number }>((resolve, reject) => {
    const worker = new Worker(file, { workerData: { ...workerData, named: true } });
    // threadId turns into -1 once the worker is gone, so it is taken now
    const owner = worker.threadId;
    worker.on('message', (message) => message === word && resolve({ worker, owner }));
    worker.on('error', reject);
  });

for (const job of ['hold', 'holdAsync']) {
  test(`a worker terminated inside ${job === 'hold' ? 'update' : 'updateAsync'} keeps the lock until release frees it`, async () => {
    const shared = createShared({ count: 7 });
    const { start, open } = gate();
    open();
    const { worker, owner } = await named({ job, buffer: shared.buffer, start }, 'holding');
    let changed = false;
    const waiting = shared.updateAsync((data) => {
      changed = true;
      data.count += 1;
    });
    await worker.terminate();
    await sleep(60);
    // the worker is gone and the lock is still its own
    assert.equal(changed, false);
    assert.deepEqual(shared.get(), { count: 7 });

    assert.equal(shared.release(owner), true);
    await waiting;
    assert.deepEqual(shared.get(), { count: 8 });
    assert.equal(shared.release(owner), false);
    shared.update((data) => {
      data.count += 1;
    });
    assert.deepEqual(shared.get(), { count: 9 });
  });
}

test('release called from the exit handler unfreezes the threads that wait in update', async () => {
  const shared = createShared({ count: 0, by: {} as Record<string, number> });
  const { start, open } = gate();
  open();
  const { worker, owner } = await named({ job: 'hold', buffer: shared.buffer, start }, 'holding');
  worker.on('exit', () => shared.release(owner));
  // three workers block in update behind the one that holds the lock
  const waiting = Array.from({ length: 3 }, (_, id) => run({ job: 'count', buffer: shared.buffer, id, rounds: 200 }));
  await sleep(200);
  assert.equal(shared.get().count, 0);
  await worker.terminate();
  await Promise.all(waiting);
  assert.equal(shared.get().count, 600);
});

test('workers terminated at any moment of a write never leave a broken value or a stuck lock', async () => {
  const shared = createShared({ writer: -1, size: 0, text: '' }, { maxBytes: 4 * 1024 * 1024 });
  let freed = 0;
  for (let round = 0; round < 40; round += 1) {
    const { worker, owner } = await named({ job: 'growForever', buffer: shared.buffer, id: round }, 'writing');
    await sleep(round % 7);
    await worker.terminate();
    // reads work before the lock is freed
    const before = shared.get();
    assert.equal([...before.text].length, before.size);
    if (shared.release(owner)) freed += 1;
    const after = shared.get();
    assert.equal([...after.text].length, after.size);
    shared.update((data) => {
      data.writer = -2;
    });
    assert.equal(shared.get().writer, -2);
  }
  // most kills land inside a write, since the worker does nothing else
  assert.ok(freed > 0, `freed ${freed} of 40`);
});
