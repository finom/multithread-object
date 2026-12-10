// Runs the browser checks in headless Chrome.
// node test/browser/run.mjs            (CHROME_PATH picks the browser)
import { runInChrome } from '../../scripts/chrome.mjs';

const report = await runInChrome('/test/browser/main.js');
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
