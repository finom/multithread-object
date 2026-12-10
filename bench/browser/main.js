// The benchmark page: the same measurements as bench/run.mjs, in a browser.

import { measure } from '/bench/measure.js';
import { attachShared, createShared } from '/dist/index.js';

const worker = new Worker('/bench/browser/ack.js');
const send = (value) =>
  new Promise((resolve) => {
    worker.onmessage = resolve;
    worker.postMessage(value);
  });
const sizes = await measure({ createShared, attachShared, send });
await fetch('/report', { method: 'POST', body: JSON.stringify({ agent: navigator.userAgent, sizes }) });
