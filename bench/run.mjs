// Measures what one change and one read cost, next to sending the same object with postMessage,
// in Node and in headless Chrome.
// node bench/run.mjs   (writes bench/results.json)
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { Worker } from 'node:worker_threads';
import { attachShared, createShared } from '../dist/index.js';
import { runInChrome } from '../scripts/chrome.mjs';
import { measure } from './measure.js';

const worker = new Worker(new URL('./ack.mjs', import.meta.url));
const send = (value) =>
  new Promise((resolve) => {
    worker.once('message', resolve);
    worker.postMessage(value);
  });
const results = { cpu: cpus()[0].model, node: { version: process.version, sizes: [] }, browser: null, threads: [] };
results.node.sizes = await measure({ createShared, attachShared, send });
await worker.terminate();
console.log('node', results.node.sizes);

const page = await runInChrome('/bench/browser/main.js', 900);
if (!page) throw new Error('The benchmark page sent no report');
results.browser = { version: page.agent.match(/Chrome\/(\d+)/)?.[1] ?? page.agent, sizes: page.sizes };
console.log('browser', results.browser);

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
