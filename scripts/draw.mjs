// Draws images/one-object.svg, the README picture, and images/card.svg, the link card of the repository.
// node scripts/draw.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const C = { surface: '#12161d', panel: '#1a202a', line: '#3a4352', text: '#eef1f5', dim: '#9aa4b2', mark: '#338ced' };
const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const text = (x, y, s, { size = 16, fill = C.text, weight = 400, anchor = 'start', font = SANS } = {}) =>
  `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;
const box = (x, y, w, h, { fill = C.panel, stroke = 'none', r = 14 } = {}) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`;
const line = (x1, y1, x2, y2, stroke = C.line) =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="2.5" stroke-linecap="round"/>`;

const THREADS = ['main thread', 'worker 1', 'worker 2'];

/** Three threads on the left, each tied to the one value on the right. */
const shared = (x, y, { scale = 1, gap = 0, width = 250, value = '{ count: 3 }' } = {}) => {
  const s = (n) => n * scale;
  let out = '';
  const valueX = x + s(330 + gap);
  const valueY = y + s(62);
  THREADS.forEach((name, i) => {
    const top = y + i * s(74);
    out += line(x + s(190), top + s(28), valueX, valueY + s(45), C.mark);
    out += box(x, top, s(190), s(56));
    out += text(x + s(95), top + s(35), name, { size: s(18), anchor: 'middle' });
  });
  out += box(valueX, valueY, s(width), s(90), { fill: C.surface, stroke: C.mark });
  out += text(valueX + s(width / 2), valueY + s(54), value, {
    size: s(width / 10.4),
    font: MONO,
    weight: 700,
    anchor: 'middle',
  });
  return out;
};

/** The same threads, each with a copy of its own, and messages between them. */
const copies = (x, y) => {
  let out = '';
  const values = ['{ count: 1 }', '{ count: 2 }', '{ count: 1 }'];
  THREADS.forEach((name, i) => {
    const top = y + i * 74;
    out += box(x, top, 190, 56);
    out += text(x + 95, top + 35, name, { size: 18, anchor: 'middle' });
    out += line(x + 190, top + 28, x + 230, top + 28);
    out += box(x + 230, top, 190, 56, { fill: C.surface, stroke: C.line });
    out += text(x + 325, top + 35, values[i], { size: 18, font: MONO, fill: C.dim, anchor: 'middle' });
  });
  return out;
};

const W = 1040;
const H = 430;
const picture =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="With postMessage every thread has its own copy of the object. With multithread-object every thread reads and changes the same one.">` +
  `<title>With postMessage every thread has its own copy of the object. With multithread-object every thread reads and changes the same one.</title>` +
  box(0, 0, W, H, { fill: C.surface, r: 20 }) +
  text(40, 56, 'postMessage', { size: 24, weight: 700 }) +
  text(40, 86, 'every thread has its own copy', { size: 16, fill: C.dim }) +
  copies(40, 140) +
  line(W / 2 - 10, 40, W / 2 - 10, H - 40) +
  text(W / 2 + 30, 56, 'multithread-object', { size: 24, weight: 700, fill: C.mark }) +
  text(W / 2 + 30, 86, 'every thread reads and changes the same one', { size: 16, fill: C.dim }) +
  shared(W / 2 + 30, 140, { scale: 0.8 }) +
  '</svg>\n';

const card =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 640" width="1280" height="640" role="img" aria-label="multithread-object: one JSON object shared between threads">` +
  `<title>multithread-object: one JSON object shared between threads</title>` +
  `<rect width="1280" height="640" fill="${C.surface}"/>` +
  text(74, 150, 'multithread-object', { size: 98, weight: 700, fill: C.mark, font: MONO }) +
  text(78, 222, 'One JSON object that every thread reads and changes.', { size: 42, fill: C.dim }) +
  shared(78, 296, { scale: 1.42, gap: 130, width: 330 }) +
  '</svg>\n';

// ---------- the speed chart, from bench/results.json ----------
const bench = JSON.parse(readFileSync(new URL('../bench/results.json', import.meta.url), 'utf8'));
const ms = (micro) => {
  const value = micro / 1000;
  return `${value >= 10 ? value.toFixed(0) : value >= 1 ? value.toFixed(1) : value.toPrecision(value < 0.01 ? 1 : 2)} ms`;
};

/** A smooth line through the points (Catmull-Rom, as cubic curves). */
const smooth = (points) => {
  let d = `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const [p0, p1, p2, p3] = [
      points[Math.max(0, i - 1)],
      points[i],
      points[i + 1],
      points[Math.min(points.length - 1, i + 2)],
    ];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
};

const X_TICKS = [
  [100, '100 B'],
  [1000, '1 KB'],
  [10_000, '10 KB'],
  [100_000, '100 KB'],
  [1_000_000, '1 MB'],
];
const Y_TICKS = [1, 10, 100, 1000, 10_000]; // microseconds

/** One panel: time against JSON size for this library and for postMessage, both axes logarithmic. */
const panel = (x, y, w, h, title, sizes) => {
  const px = (bytes) => x + ((Math.log10(bytes) - 2) / 4) * w;
  const py = (micro) => y + h - (Math.log10(micro) / 4) * h;
  let out = text(x, y - 26, title, { size: 20, weight: 700 });
  for (const tick of Y_TICKS) {
    out += `<line x1="${x}" y1="${py(tick)}" x2="${x + w}" y2="${py(tick)}" stroke="${C.line}" stroke-width="1" opacity="0.6"/>`;
    out += text(x - 10, py(tick) + 5, `${tick / 1000} ms`, { size: 13, fill: C.dim, anchor: 'end' });
  }
  for (const [bytes, label] of X_TICKS)
    out += text(px(bytes), y + h + 24, label, { size: 13, fill: C.dim, anchor: 'middle' });
  const mine = sizes.map((size) => [px(size.bytes), py(size.update + size.freshRead)]);
  const other = sizes.map((size) => [px(size.bytes), py(size.postMessage)]);
  out += `<path d="${smooth(other)}" fill="none" stroke="${C.dim}" stroke-width="2.5" stroke-linecap="round"/>`;
  out += `<path d="${smooth(mine)}" fill="none" stroke="${C.mark}" stroke-width="3" stroke-linecap="round"/>`;
  const first = sizes[0];
  const last = sizes.at(-1);
  out += text(mine[0][0] + 10, mine[0][1] + 22, ms(first.update + first.freshRead), {
    size: 15,
    weight: 700,
    fill: C.mark,
  });
  out += text(other[0][0] + 10, other[0][1] - 12, ms(first.postMessage), { size: 15, fill: C.dim });
  out += text(x + w + 10, mine.at(-1)[1] + 1, ms(last.update + last.freshRead), {
    size: 15,
    weight: 700,
    fill: C.mark,
  });
  out += text(x + w + 10, other.at(-1)[1] + 15, ms(last.postMessage), { size: 15, fill: C.dim });
  return out;
};

const chart = (() => {
  const CW = 1040;
  const CH = 540;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CW} ${CH}" width="${CW}" height="${CH}" role="img" aria-label="Time for one change to reach another thread, by JSON size, in Node and in Chrome: multithread-object against one postMessage.">` +
    `<title>Time for one change to reach another thread, by JSON size, in Node and in Chrome: multithread-object against one postMessage.</title>` +
    box(0, 0, CW, CH, { fill: C.surface, r: 20 }) +
    text(40, 56, 'How speed depends on size', { size: 24, weight: 700 }) +
    text(40, 86, `Time for one change to reach another thread, by size of the JSON. ${bench.cpu}.`, {
      size: 16,
      fill: C.dim,
    }) +
    `<line x1="40" y1="116" x2="68" y2="116" stroke="${C.mark}" stroke-width="3" stroke-linecap="round"/>` +
    text(78, 121, 'multithread-object', { size: 15 }) +
    `<line x1="240" y1="116" x2="268" y2="116" stroke="${C.dim}" stroke-width="2.5" stroke-linecap="round"/>` +
    text(278, 121, 'postMessage', { size: 15 }) +
    panel(105, 200, 355, 280, `Node ${bench.node.version.replace('v', '').split('.')[0]}`, bench.node.sizes) +
    panel(600, 200, 355, 280, `Chrome ${bench.browser.version}`, bench.browser.sizes) +
    '</svg>\n'
  );
})();

mkdirSync(new URL('../images/', import.meta.url), { recursive: true });
writeFileSync(new URL('../images/speed.svg', import.meta.url), chart);
writeFileSync(new URL('../images/one-object.svg', import.meta.url), picture);
writeFileSync(new URL('../images/card.svg', import.meta.url), card);
console.log('images/one-object.svg\nimages/card.svg\nimages/speed.svg');
