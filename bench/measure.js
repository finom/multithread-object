// The measurements, the same code for Node and for a browser.

export const SIZES = [
  100, 300, 1000, 2000, 3000, 5000, 7000, 10_000, 30_000, 100_000, 300_000, 600_000, 1_000_000, 3_000_000, 10_000_000,
  30_000_000, 60_000_000, 100_000_000,
];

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
const time = (work) => {
  work();
  const samples = [];
  const end = performance.now() + 1500;
  let batch = 1;
  while (performance.now() < end && samples.length < 15) {
    const started = performance.now();
    for (let i = 0; i < batch; i += 1) work();
    const took = performance.now() - started;
    if (took < 20) batch *= 2;
    else samples.push((took / batch) * 1000);
  }
  return samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
};

/**
 * `send(value)` posts the value to a worker and resolves when the worker's one-number answer is back.
 * Gives, per size and in microseconds: an update, a read after a change, a read with no change, one postMessage.
 */
export const measure = async ({ createShared, attachShared, send }) => {
  const sizes = [];
  for (const bytes of SIZES) {
    const value = sample(bytes);
    const shared = createShared(value, { maxBytes: 2 ** 28 });
    const reader = attachShared(shared.buffer);
    const add = (data) => {
      data.count += 1;
    };
    const update = time(() => shared.update(add));
    // a read after another handle changed the value: copy, decode, parse, freeze
    const freshRead =
      time(() => {
        shared.update(add);
        reader.get();
      }) - update;
    const cachedRead = time(() => reader.get());
    // the median of several batches, so one slow batch does not bend the line
    const rounds = Math.max(3, Math.min(2000, Math.round(20_000_000 / bytes)));
    for (let i = 0; i < Math.min(30, rounds * 2); i += 1) await send(value);
    const batches = [];
    for (let batch = 0; batch < 9; batch += 1) {
      const started = performance.now();
      for (let i = 0; i < rounds; i += 1) await send(value);
      batches.push(((performance.now() - started) / rounds) * 1000);
    }
    const postMessage = batches.sort((a, b) => a - b)[4];
    sizes.push({ bytes: shared.byteLength, update, freshRead, cachedRead, postMessage });
  }
  return sizes;
};
