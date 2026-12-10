// Draws images/one-object.svg, the README picture, images/speed.svg, the benchmark chart, and images/card.svg,
// the link card of the repository. A paper look: cream ground, ink outlines, teal for this library.
// node scripts/draw.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const C = {
  surface: '#f4efe4',
  panel: '#fffdf7',
  line: '#d3cab6',
  text: '#22201c',
  dim: '#6b6558',
  mark: '#0b7a75',
};
const OTHER = '#c8502b'; // postMessage: a colour of its own, as strong as ours
const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const text = (x, y, s, { size = 16, fill = C.text, weight = 400, anchor = 'start', font = SANS } = {}) =>
  `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;
const box = (x, y, w, h, { fill = C.panel, stroke = C.text, r = 8, dash = '' } = {}) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
const line = (x1, y1, x2, y2, stroke = C.text) =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="2.5" stroke-linecap="round"/>`;

const THREADS = ['main thread', 'worker 1', 'worker 2'];

/** Three threads, each tied to the one value. `s` scales everything. */
const shared = (x, y, s = 1) => {
  let out = '';
  const valueX = x + 250 * s;
  const valueY = y + 62 * s;
  THREADS.forEach((name, i) => {
    const top = y + i * 74 * s;
    out += line(x + 170 * s, top + 28 * s, valueX, valueY + 45 * s, C.mark);
    out += box(x, top, 170 * s, 56 * s);
    out += text(x + 85 * s, top + 34 * s, name, { size: 17 * s, anchor: 'middle' });
  });
  out += box(valueX, valueY, 190 * s, 90 * s, { fill: C.mark, stroke: C.mark });
  out += text(valueX + 95 * s, valueY + 52 * s, '{ count: 3 }', {
    size: 19 * s,
    font: MONO,
    weight: 700,
    fill: '#ffffff',
    anchor: 'middle',
  });
  return out;
};

/** The same threads, each with a copy of its own. */
const copies = (x, y) => {
  let out = '';
  const values = ['{ count: 1 }', '{ count: 2 }', '{ count: 1 }'];
  THREADS.forEach((name, i) => {
    const top = y + i * 74;
    out += line(x + 170, top + 28, x + 250, top + 28, OTHER);
    out += box(x, top, 170, 56);
    out += text(x + 85, top + 34, name, { size: 17, anchor: 'middle' });
    out += box(x + 250, top, 190, 56, { stroke: OTHER, dash: '6 5' });
    out += text(x + 345, top + 35, values[i], { size: 17, font: MONO, fill: OTHER, anchor: 'middle' });
  });
  return out;
};

const W = 1040;
const H = 400;
const picture =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="With postMessage every thread has its own copy of the object. With multithread-object every thread reads and changes the same one.">` +
  `<title>With postMessage every thread has its own copy of the object. With multithread-object every thread reads and changes the same one.</title>` +
  `<rect width="${W}" height="${H}" rx="20" fill="${C.surface}"/>` +
  text(40, 60, 'postMessage', { size: 24, weight: 700, font: MONO, fill: OTHER }) +
  text(40, 90, 'every thread has its own copy', { size: 16, fill: C.dim }) +
  copies(40, 140) +
  `<line x1="${W / 2}" y1="40" x2="${W / 2}" y2="${H - 40}" stroke="${C.line}" stroke-width="2" stroke-dasharray="2 8" stroke-linecap="round"/>` +
  text(W / 2 + 40, 60, 'multithread-object', { size: 24, weight: 700, font: MONO, fill: C.mark }) +
  text(W / 2 + 40, 90, 'every thread reads and changes the same one', { size: 16, fill: C.dim }) +
  shared(W / 2 + 40, 140) +
  '</svg>\n';

const card =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 640" width="1280" height="640" role="img" aria-label="multithread-object: one JSON object shared by all workers">` +
  `<title>multithread-object: one JSON object shared by all workers</title>` +
  `<rect width="1280" height="640" fill="${C.surface}"/>` +
  text(78, 150, 'multithread-object', { size: 98, weight: 700, fill: C.text, font: MONO }) +
  text(82, 218, 'One JSON object shared by all workers, in a browser or in Node.', { size: 38, fill: C.dim }) +
  shared(310, 282, 1.5) +
  '</svg>\n';

// ---------- the speed chart, from bench/results.json ----------
const bench = JSON.parse(readFileSync(new URL('../bench/results.json', import.meta.url), 'utf8'));
const ms = (micro) => {
  const value = micro / 1000;
  return `${value >= 10 ? value.toFixed(0) : value >= 1 ? value.toFixed(1) : value.toPrecision(value < 0.01 ? 1 : 2)} ms`;
};

/** A smooth line through the points that never swings past them (monotone cubic curves). */
const smooth = (points) => {
  const n = points.length;
  const slope = [];
  for (let i = 0; i < n - 1; i += 1) slope.push((points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0]));
  const tangent = points.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === n - 1) return slope[n - 2];
    if (slope[i - 1] * slope[i] <= 0) return 0;
    return (2 * slope[i - 1] * slope[i]) / (slope[i - 1] + slope[i]);
  });
  let d = `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    const third = (x2 - x1) / 3;
    d += ` C${(x1 + third).toFixed(1)} ${(y1 + tangent[i] * third).toFixed(1)} ${(x2 - third).toFixed(1)} ${(y2 - tangent[i + 1] * third).toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  }
  return d;
};

const kb = (bytes) => (bytes === 0 ? '0' : bytes >= 1_000_000 ? `${bytes / 1_000_000} MB` : `${bytes / 1000} KB`);

/** One panel: time against JSON size, up to `maxBytes` and `maxMs`, for this library and for postMessage. */
const panel = (x, y, w, h, title, all, maxBytes, maxMs) => {
  const sizes = all.filter((size) => size.bytes <= maxBytes * 1.02);
  const px = (bytes) => x + (bytes / maxBytes) * w;
  const py = (micro) => y + h - (micro / 1000 / maxMs) * h;
  let out = text(x, y - 22, title, { size: 17, weight: 700 });
  for (let i = 0; i <= 4; i += 1) {
    const tick = (maxMs / 4) * i;
    out += `<line x1="${x}" y1="${py(tick * 1000)}" x2="${x + w}" y2="${py(tick * 1000)}" stroke="${C.line}" stroke-width="1"/>`;
    out += text(x - 10, py(tick * 1000) + 5, `${Number(tick.toPrecision(3))} ms`, {
      size: 13,
      fill: C.dim,
      anchor: 'end',
    });
    out += text(px((maxBytes / 4) * i), y + h + 24, kb((maxBytes / 4) * i), {
      size: 13,
      fill: C.dim,
      anchor: 'middle',
    });
  }
  const mine = sizes.map((size) => [px(size.bytes), py(size.update + size.freshRead)]);
  const other = sizes.map((size) => [px(size.bytes), py(size.postMessage)]);
  out += `<path d="${smooth(other)}" fill="none" stroke="${OTHER}" stroke-width="3" stroke-linecap="round"/>`;
  out += `<path d="${smooth(mine)}" fill="none" stroke="${C.mark}" stroke-width="3" stroke-linecap="round"/>`;
  const last = sizes.at(-1);
  const a = last.update + last.freshRead;
  const b = last.postMessage;
  out += text(x + w + 10, mine.at(-1)[1] + 5, ms(a), { size: 15, weight: 700, fill: C.mark });
  out += text(x + w + 10, other.at(-1)[1] + 5, ms(b), { size: 15, weight: 700, fill: OTHER });
  const verdict = a > b ? `${(a / b).toFixed(1)}× slower` : `${(b / a).toFixed(1)}× faster`;
  out += text(x + w, y - 22, verdict, { size: 13, fill: C.dim, anchor: 'end' });
  return out;
};

const chart = (() => {
  const CW = 1040;
  const CH = 1200;
  const node = `Node ${bench.node.version.replace('v', '').split('.')[0]}`;
  const chrome = `Chrome ${bench.browser.version}`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CW} ${CH}" width="${CW}" height="${CH}" role="img" aria-label="Time for one change to reach another thread, by JSON size, in Node and in Chrome: multithread-object against one postMessage. Faster for small objects, slower for big ones.">` +
    `<title>Time for one change to reach another thread, by JSON size, in Node and in Chrome: multithread-object against one postMessage. Faster for small objects, slower for big ones.</title>` +
    `<rect width="${CW}" height="${CH}" rx="20" fill="${C.surface}"/>` +
    text(40, 56, 'How speed depends on size', { size: 24, weight: 700 }) +
    text(40, 86, `Time for one change to reach another thread, by size of the JSON. ${bench.cpu}.`, {
      size: 16,
      fill: C.dim,
    }) +
    `<line x1="40" y1="116" x2="68" y2="116" stroke="${C.mark}" stroke-width="3" stroke-linecap="round"/>` +
    text(78, 121, 'multithread-object', { size: 15 }) +
    `<line x1="240" y1="116" x2="268" y2="116" stroke="${OTHER}" stroke-width="3" stroke-linecap="round"/>` +
    text(278, 121, 'postMessage', { size: 15 }) +
    panel(105, 200, 320, 230, `${node}, to 10 KB`, bench.node.sizes, 10_000, 0.1) +
    panel(625, 200, 320, 230, `${chrome}, to 10 KB`, bench.browser.sizes, 10_000, 0.1) +
    panel(105, 550, 320, 230, `${node}, to 1 MB`, bench.node.sizes, 1_000_000, 10) +
    panel(625, 550, 320, 230, `${chrome}, to 1 MB`, bench.browser.sizes, 1_000_000, 10) +
    panel(105, 900, 320, 230, `${node}, to 100 MB`, bench.node.sizes, 100_000_000, 1200) +
    panel(625, 900, 320, 230, `${chrome}, to 100 MB`, bench.browser.sizes, 100_000_000, 1200) +
    '</svg>\n'
  );
})();

mkdirSync(new URL('../images/', import.meta.url), { recursive: true });
writeFileSync(new URL('../images/speed.svg', import.meta.url), chart);
writeFileSync(new URL('../images/one-object.svg', import.meta.url), picture);
writeFileSync(new URL('../images/card.svg', import.meta.url), card);
console.log('images/one-object.svg\nimages/card.svg\nimages/speed.svg');
