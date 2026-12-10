// Measures what one change and one read cost, next to sending the same object with postMessage.
// node bench/run.mjs   (writes bench/results.json)
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { Worker } from 'node:worker_threads';
import { attachShared, createShared } from '../dist/index.js';

/** An object whose JSON is about `bytes` long: a list of small records, like rows of a table. */
const sample = (bytes) => {
  const rows = [];
  let size = 20;
  for (let id = 0; size < bytes; id += 1) {
    const row = { id, name: `item ${id}`, price: (id * 7919) % 1000, tags: ['a', 'b'], on: id % 2 === 0 };
    size += JSON.stringify(row).length + 1;
    rows.push(row);
  }
  return { count: 0, rows };
};

/** Microseconds per call: the median of several timed batches. */
const time = (work, seconds = 0.4) => {
  work();
  const samples = [];
  const end = performance.now() + seconds * 1000 * 5;
  let batch = 1;
  while (performance.now() < end && samples.length < 25) {
    const started = performance.now();
    for (let i = 0; i < batch; i += 1) work();
    const took = performance.now() - started;
    if (took < 20) batch *= 2;
    else samples.push((took / batch) * 1000);
  }
  return samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
};

// One send of the object to a worker. The worker answers with one number, which costs next to nothing.
const sends = async (value, rounds) => {
  const worker = new Worker(new URL('./ack.mjs', import.meta.url));
  const once = () =>
    new Promise((resolve) => {
      worker.once('message', resolve);
      worker.postMessage(value);
    });
  for (let i = 0; i < 50; i += 1) await once();
  const started = performance.now();
  for (let i = 0; i < rounds; i += 1) await once();
  const took = performance.now() - started;
  await worker.terminate();
  return (took / rounds) * 1000;
};

const results = { node: process.version, cpu: cpus()[0].model, sizes: [], threads: [] };

for (const [label, bytes, rounds] of [
  ['100 bytes', 100, 20000],
  ['1 KB', 1000, 20000],
  ['10 KB', 10_000, 5000],
  ['100 KB', 100_000, 1000],
  ['1 MB', 1_000_000, 100],
]) {
  const value = sample(bytes);
  const shared = createShared(value);
  const reader = attachShared(shared.buffer);
  const update = time(() =>
    shared.update((data) => {
      data.count += 1;
    })
  );
  // a read after another handle changed the value: copy, decode, parse
  const freshRead =
    time(() => {
      shared.update((data) => {
        data.count += 1;
      });
      reader.get();
    }) - update;
  const cachedRead = time(() => reader.get());
  const postMessage = await sends(value, rounds);
  results.sizes.push({ label, bytes: shared.byteLength, update, freshRead, cachedRead, postMessage });
  console.log(label, { update, freshRead, cachedRead, postMessage });
}

// Several threads change one small object at once.
for (const threads of [1, 2, 4, 8]) {
  const rounds = 20000;
  const shared = createShared({ count: 0 });
  const gate = new SharedArrayBuffer(4);
  const workers = Array.from(
    { length: threads },
    () =>
      new Promise((resolve) => {
        const worker = new Worker(new URL('./counter.mjs', import.meta.url), {
          workerData: { buffer: shared.buffer, gate, rounds },
        });
        worker.on('message', resolve);
      })
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  const started = performance.now();
  Atomics.store(new Int32Array(gate), 0, 1);
  Atomics.notify(new Int32Array(gate), 0);
  await Promise.all(workers);
  const took = performance.now() - started;
  if (shared.get().count !== threads * rounds) throw new Error('lost updates');
  results.threads.push({ threads, updatesPerSecond: Math.round((threads * rounds) / (took / 1000)) });
  console.log(threads, 'threads', results.threads.at(-1).updatesPerSecond, 'updates/s');
}

writeFileSync(new URL('./results.json', import.meta.url), `${JSON.stringify(results, null, 2)}\n`);
