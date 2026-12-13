import { attachShared } from '/dist/index.js';

self.onmessage = async ({ data: { job, buffer, rounds, gate, owner } }) => {
  const shared = attachShared(buffer, owner === undefined ? {} : { owner });
  if (job === 'count') {
    for (let i = 0; i < rounds; i += 1) {
      shared.update((data) => {
        data.count += 1;
      });
    }
  } else if (job === 'grow') {
    for (let i = 0; i < rounds; i += 1) {
      const size = (997 * (i + 1)) % 40000;
      shared.set({ size, text: '🦫'.repeat(size) });
    }
  } else if (job === 'hold') {
    shared.update(() => {
      self.postMessage('holding');
      Atomics.wait(new Int32Array(gate), 0, 0);
    });
  }
  self.postMessage('done');
};
