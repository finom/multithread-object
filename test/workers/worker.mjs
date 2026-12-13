// One worker for all the thread tests: it does the job named in workerData and reports back.
import { parentPort, threadId, workerData } from 'node:worker_threads';
import { attachShared } from '../../dist/index.js';

const { job, buffer, id, rounds, start } = workerData;
// A worker the test will terminate names itself, so the test can free its lock.
const shared = attachShared(buffer, workerData.named ? { owner: threadId } : {});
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
} else if (job === 'countMixed') {
  // Each round starts an updateAsync and, without waiting for it, a plain update.
  const add = (data) => {
    data.count += 1;
  };
  for (let i = 0; i < rounds; i += 1) {
    const later = shared.updateAsync(add);
    try {
      // goes through when the updateAsync is still waiting for another thread
      shared.update(add);
    } catch {
      // the updateAsync got the lock at once, so this thread holds it: let it finish first
      await later;
      shared.update(add);
    }
    await later;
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
} else if (job === 'holdFor') {
  // Takes the lock and lets go by itself after a while.
  shared.update(() => {
    parentPort.postMessage('holding');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.ms);
  });
} else if (job === 'growForever') {
  // Writes without end, to be terminated at some moment.
  parentPort.postMessage('writing');
  for (let i = 0; ; i += 1) {
    const size = (997 * (i + 1)) % 30000;
    shared.set({ writer: id, size, text: String.fromCodePoint(0x1f9ab).repeat(size) });
  }
} else if (job === 'holdAsync') {
  // Takes the lock in updateAsync and never lets go.
  await shared.updateAsync(async () => {
    parentPort.postMessage('holding');
    await new Promise(() => setTimeout(() => undefined, 2 ** 30));
  });
} else if (job === 'hold') {
  // Takes the lock and keeps it until told to let go.
  shared.update(() => {
    parentPort.postMessage('holding');
    Atomics.wait(new Int32Array(start), 1, 0);
  });
}
parentPort.postMessage('done');
