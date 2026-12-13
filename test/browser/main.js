// Runs in a real browser page, on its main thread, with workers next to it.
import { createShared } from '/dist/index.js';

const report = { checks: {}, agent: navigator.userAgent };
const check = (name, ok, detail) => {
  report.checks[name] = ok ? 'ok' : `FAILED ${detail ?? ''}`;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Starts a worker on a job; `done` resolves when it finishes, `said(text)` when it posts that text. */
const start = (message) => {
  const worker = new Worker('/test/browser/worker.js', { type: 'module' });
  const waiting = new Map();
  const seen = new Set();
  worker.onmessage = ({ data }) => {
    seen.add(data);
    waiting.get(data)?.();
  };
  const said = (text) => new Promise((resolve) => (seen.has(text) ? resolve() : waiting.set(text, resolve)));
  worker.postMessage(message);
  return { worker, said, done: said('done').then(() => worker.terminate()) };
};

const run = async () => {
  check('the page is cross-origin isolated', self.crossOriginIsolated === true);

  // 1. Workers and the main thread count on one object.
  const counter = createShared({ count: 0 });
  const workers = Array.from({ length: 4 }, () => start({ job: 'count', buffer: counter.buffer, rounds: 1000 }));
  for (let i = 0; i < 300; i += 1) {
    await counter.updateAsync((data) => {
      data.count += 1;
    });
  }
  await Promise.all(workers.map((worker) => worker.done));
  check('4 workers and the main thread lose no update', counter.get().count === 4300, counter.get().count);

  // 2. The main thread reads while a worker changes the size of the value and the memory grows.
  const growing = createShared({ size: 0, text: '' }, { maxBytes: 4 * 1024 * 1024 });
  const before = growing.buffer.byteLength;
  const writer = start({ job: 'grow', buffer: growing.buffer, rounds: 300 });
  let torn = 0;
  let reads = 0;
  let finished = false;
  writer.done.then(() => {
    finished = true;
  });
  const versions = new Set();
  while (!finished) {
    for (let i = 0; i < 100; i += 1) {
      const value = growing.get();
      reads += 1;
      versions.add(growing.version);
      if ([...value.text].length !== value.size) torn += 1;
    }
    await sleep(0);
  }
  check('no half-written value in the reads of the main thread', torn === 0 && reads > 0, `${torn} of ${reads}`);
  check('the main thread saw many different values', versions.size > 20, versions.size);
  check('the memory grew', growing.buffer.byteLength > before && growing.buffer.growable, growing.buffer.byteLength);

  // 3. A worker holds the lock: the main thread may not block.
  const held = createShared({ count: 7 });
  const gate = new SharedArrayBuffer(4);
  const holder = start({ job: 'hold', buffer: held.buffer, gate });
  await holder.said('holding');
  check('get answers while a worker holds the lock', held.get().count === 7);
  let message = 'no error';
  try {
    held.set({ count: 0 });
  } catch (error) {
    message = error.message;
  }
  check('update on the main thread says to use updateAsync', /use updateAsync\(\)/.test(message), message);
  let changed = false;
  const waiting = held.updateAsync((data) => {
    changed = true;
    return { count: data.count + 1 };
  });
  await sleep(60);
  check('updateAsync waits without freezing the page', changed === false && held.get().count === 7);
  Atomics.store(new Int32Array(gate), 0, 1);
  Atomics.notify(new Int32Array(gate), 0);
  await waiting;
  await holder.done;
  check('updateAsync goes through when the lock is free', held.get().count === 8, held.get().count);
  held.update((data) => ({ count: data.count + 1 }));
  check('update works on the main thread when nobody holds the lock', held.get().count === 9);

  // 4. A worker is terminated while it holds the lock: release frees it.
  const stuck = createShared({ count: 1 });
  const dead = start({ job: 'hold', buffer: stuck.buffer, gate: new SharedArrayBuffer(4), owner: 42 });
  await dead.said('holding');
  dead.worker.terminate();
  let went = false;
  const behind = stuck.updateAsync((data) => {
    went = true;
    return { count: data.count + 1 };
  });
  await sleep(60);
  check('the lock of a terminated worker stays taken', went === false && stuck.get().count === 1);
  check('release frees it', stuck.release(42) === true && stuck.release(42) === false);
  await behind;
  check('the waiting updateAsync goes through after release', stuck.get().count === 2, stuck.get().count);

  // 5. The same counting on an engine without Atomics.waitAsync.
  const had = typeof Atomics.waitAsync === 'function';
  delete Atomics.waitAsync;
  const polled = createShared({ count: 0 });
  const more = Array.from({ length: 3 }, () => start({ job: 'count', buffer: polled.buffer, rounds: 500 }));
  for (let i = 0; i < 100; i += 1) await polled.updateAsync((data) => ({ count: data.count + 1 }));
  await Promise.all(more.map((worker) => worker.done));
  check('this browser has Atomics.waitAsync', had);
  check('updateAsync works without Atomics.waitAsync', polled.get().count === 1600, polled.get().count);
};

run()
  .catch((error) => check('the page ran to the end', false, error.stack))
  .then(() => fetch('/report', { method: 'POST', body: JSON.stringify(report) }));
