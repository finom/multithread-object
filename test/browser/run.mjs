// Serves the built library to a headless browser with the two headers shared memory needs, and waits for its report.
// node test/browser/run.mjs            (CHROME_PATH picks the browser)
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const browser = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
].find((path) => path && existsSync(path));
if (!browser) {
  console.error('No Chrome found; set CHROME_PATH');
  process.exit(1);
}

const types = { '.js': 'text/javascript', '.html': 'text/html', '.map': 'application/json' };
let finish;
const reported = new Promise((resolve) => {
  finish = resolve;
});

const server = createServer((request, response) => {
  // Without these two headers a page gets no SharedArrayBuffer.
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (request.method === 'POST' && request.url === '/report') {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      response.end('ok');
      finish(JSON.parse(body));
    });
    return;
  }
  if (request.url === '/') {
    response.setHeader('Content-Type', 'text/html');
    response.end(
      '<!doctype html><title>multithread-object</title><script type="module" src="/test/browser/main.js"></script>'
    );
    return;
  }
  const path = join(root, normalize(request.url.split('?')[0]));
  if (!path.startsWith(root) || !existsSync(path)) {
    response.statusCode = 404;
    response.end();
    return;
  }
  response.setHeader('Content-Type', types[extname(path)] ?? 'application/octet-stream');
  response.end(readFileSync(path));
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const profile = mkdtempSync(join(tmpdir(), 'multithread-object-'));
const chrome = spawn(
  browser,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${server.address().port}/`,
  ],
  { stdio: 'ignore' }
);

const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 90_000));
const report = await Promise.race([reported, timeout]);
chrome.kill();
server.close();
rmSync(profile, { recursive: true, force: true, maxRetries: 5 });

if (!report) {
  console.error('The page sent no report in 90 seconds');
  process.exit(1);
}
console.log(report.agent);
let failed = 0;
for (const [name, result] of Object.entries(report.checks)) {
  console.log(result === 'ok' ? '✔' : '✖', name, result === 'ok' ? '' : result);
  if (result !== 'ok') failed += 1;
}
process.exit(failed ? 1 : 0);
