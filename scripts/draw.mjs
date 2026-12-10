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
  text(72, 150, 'multithread-object', { size: 112, weight: 700, fill: C.mark, font: MONO }) +
  text(78, 222, 'One JSON object that every thread reads and changes.', { size: 42, fill: C.dim }) +
  shared(78, 296, { scale: 1.42, gap: 130, width: 330 }) +
  '</svg>\n';

// ---------- the speed chart, from bench/results.json ----------
const NAME = 'multithread-object';
const bench = JSON.parse(readFileSync(new URL('../bench/results.json', import.meta.url), 'utf8'));
const ms = (micro) => {
  const value = micro / 1000;
  return `${value >= 10 ? value.toFixed(0) : value >= 1 ? value.toFixed(1) : value.toPrecision(value < 0.01 ? 1 : 2)} ms`;
};
const names = ['150 bytes', '1 KB', '10 KB', '100 KB', '1 MB'];
const chart = (() => {
  const CW = 1040;
  const rowH = 78;
  const top = 150;
  const CH = top + bench.sizes.length * rowH + 30;
  const left = 170;
  const full = CW - left - 230; // the longer bar of every row has this length
  let out =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CW} ${CH}" width="${CW}" height="${CH}" role="img" aria-label="Time for one change to reach another thread: this library against postMessage, by JSON size.">` +
    `<title>Time for one change to reach another thread: this library against postMessage, by JSON size.</title>` +
    box(0, 0, CW, CH, { fill: C.surface, r: 20 }) +
    text(40, 56, 'One change, seen by another thread', { size: 24, weight: 700 }) +
    text(40, 86, `Each pair is drawn to its own scale. ${bench.node.replace('v', 'Node ')}, ${bench.cpu}.`, {
      size: 16,
      fill: C.dim,
    }) +
    `<rect x="40" y="108" width="16" height="16" rx="4" fill="${C.mark}"/>` +
    text(64, 122, NAME, { size: 15 }) +
    `<rect x="${64 + NAME.length * 8.4 + 24}" y="108" width="16" height="16" rx="4" fill="${C.line}"/>` +
    text(64 + NAME.length * 8.4 + 48, 122, 'postMessage, one send', { size: 15 });
  bench.sizes.forEach((size, i) => {
    const y = top + i * rowH;
    const mine = size.update + size.freshRead;
    const longest = Math.max(mine, size.postMessage);
    const width = (mine / longest) * full;
    const other = (size.postMessage / longest) * full;
    const ratio =
      mine < size.postMessage
        ? `${(size.postMessage / mine).toFixed(1)}× faster`
        : `${(mine / size.postMessage).toFixed(1)}× slower`;
    out += text(left - 20, y + 34, names[i], { size: 18, anchor: 'end' });
    out += `<rect x="${left}" y="${y}" width="${width.toFixed(1)}" height="24" rx="4" fill="${C.mark}"/>`;
    out += text(left + width + 12, y + 18, ms(mine), { size: 16, weight: 700 });
    out += text(left + width + 12 + ms(mine).length * 9.6 + 10, y + 18, ratio, { size: 15, fill: C.dim });
    out += `<rect x="${left}" y="${y + 26}" width="${other.toFixed(1)}" height="24" rx="4" fill="${C.line}"/>`;
    out += text(left + other + 12, y + 44, ms(size.postMessage), { size: 16, fill: C.dim });
  });
  return `${out}</svg>\n`;
})();

mkdirSync(new URL('../images/', import.meta.url), { recursive: true });
writeFileSync(new URL('../images/speed.svg', import.meta.url), chart);
writeFileSync(new URL('../images/one-object.svg', import.meta.url), picture);
writeFileSync(new URL('../images/card.svg', import.meta.url), card);
console.log('images/one-object.svg\nimages/card.svg\nimages/speed.svg');
