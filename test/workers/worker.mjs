// One worker for all the thread tests: it does the job named in workerData and reports back.
import { parentPort, workerData } from 'node:worker_threads';
import { attachShared } from '../../dist/index.js';

const { job, buffer, id, rounds, start } = workerData;
const shared = attachShared(buffer);
// Start together with the other workers, so they really collide.
if (start) Atomics.wait(new Int32Array(start), 0, 0);

if (job === 'count') {
  for (let i = 0; i < rounds; i += 1) {
    shared.update((data) => {
      data.count += 1;
      data.by[id] = (data.by[id] ?? 0) + 1;
    });
  }
} else if (job === 'countAsync') {
  for (let i = 0; i < rounds; i += 1) {
    await shared.updateAsync(async (data) => {
      if (i % 50 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      data.count += 1;
    });
  }
} else if (job === 'countPolling') {
  // An engine without Atomics.waitAsync
  delete Atomics.waitAsync;
  for (let i = 0; i < rounds; i += 1) await shared.updateAsync((data) => ({ ...data, count: data.count + 1 }));
} else if (job === 'grow') {
  // Each write is a different size, so the buffer grows under the readers and the other writers.
  for (let i = 0; i < rounds; i += 1) {
    const size = ((id + 1) * 997 * (i + 1)) % 60000;
    shared.set({ writer: id, size, text: String.fromCodePoint(0x1f9ab).repeat(size) });
  }
} else if (job === 'read') {
  // Reads as fast as it can while others write; every value must be whole.
  let reads = 0;
  let torn = 0;
  const versions = new Set();
  while (Atomics.load(new Int32Array(start), 1) === 0) {
    const value = shared.get();
    reads += 1;
    versions.add(shared.version);
    if ([...value.text].length !== value.size) torn += 1;
  }
  parentPort.postMessage({ reads, torn, versions: versions.size });
} else if (job === 'noBlocking') {
  // A browser's main thread: Atomics.wait throws there.
  Atomics.wait = () => {
    throw new TypeError('Atomics.wait cannot be called in this context');
  };
  const report = { read: shared.get() };
  try {
    shared.set({ count: 0 });
  } catch (error) {
    report.error = error.message;
  }
  await shared.updateAsync((data) => ({ count: data.count + 1 }));
  report.after = shared.get();
  // with the lock free, the plain update works too
  shared.update((data) => ({ count: data.count + 1 }));
  parentPort.postMessage(report);
} else if (job === 'hold') {
  // Takes the lock and keeps it until told to let go.
  shared.update(() => {
    parentPort.postMessage('holding');
    Atomics.wait(new Int32Array(start), 1, 0);
  });
}
parentPort.postMessage('done');
