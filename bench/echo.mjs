// The postMessage way: take the object, change one field, send it back.
import { parentPort } from 'node:worker_threads';

parentPort.on('message', (data) => {
  data.count += 1;
  parentPort.postMessage(data);
});
