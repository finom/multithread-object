import { parentPort, workerData } from 'node:worker_threads';
import { attachShared } from '../dist/index.js';

const shared = attachShared(workerData.buffer);
Atomics.wait(new Int32Array(workerData.gate), 0, 0);
for (let i = 0; i < workerData.rounds; i += 1) {
  shared.update((data) => {
    data.count += 1;
  });
}
parentPort.postMessage('done');
