// The postMessage way: the object arrives as a copy, and a small answer goes back.
import { parentPort } from 'node:worker_threads';

parentPort.on('message', (data) => {
  parentPort.postMessage(data.count);
});
