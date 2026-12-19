import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

/** Finds Edge / Chrome / Chromium for headless PDF printing. MYTHOS_BROWSER overrides. */
export function findBrowser() {
  const c = [];
  if (process.env.MYTHOS_BROWSER) c.push(process.env.MYTHOS_BROWSER);
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  for (const b of pf) c.push(path.join(b, 'Microsoft/Edge/Application/msedge.exe'), path.join(b, 'Google/Chrome/Application/chrome.exe'));
  c.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  for (const n of ['microsoft-edge', 'microsoft-edge-stable', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [n], { encoding: 'utf8' });
    if (r.status === 0) c.push(r.stdout.split(/\r?\n/)[0].trim());
  }
  try { const cache = path.join(os.homedir(), '.cache/ms-playwright'); for (const d of fs.readdirSync(cache).filter((x) => x.startsWith('chromium-')).sort().reverse()) c.push(path.join(cache, d, 'chrome-linux/chrome'), path.join(cache, d, 'chrome-linux64/chrome')); } catch { /* none */ }
  return c.find((p) => p && fs.existsSync(p)) || null;
}

export function htmlToPdf(html, outFile, { timeoutMs = 60000 } = {}) {
  const browser = findBrowser();
  if (!browser) { const e = new Error('No Edge or Chrome was found to make the PDF.'); e.code = 'NO_BROWSER'; return Promise.reject(e); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-pdf-')), page = path.join(dir, 'print.html');
  fs.writeFileSync(page, html);
  const args = ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', `--user-data-dir=${path.join(dir, 'profile')}`, `--print-to-pdf=${outFile}`, '--allow-file-access-from-files'];
  if (process.platform === 'linux') args.push('--no-sandbox');
  args.push(`file://${page.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:')}`);
  return new Promise((resolve, reject) => {
    const p = spawn(browser, args, { stdio: 'ignore' });
    const done = (err) => { clearTimeout(timer); fs.rmSync(dir, { recursive: true, force: true }); err ? reject(err) : resolve(); };
    const timer = setTimeout(() => { p.kill('SIGKILL'); done(new Error('The PDF took too long to create.')); }, timeoutMs);
    p.on('error', (e) => done(e));
    p.on('exit', () => { fs.existsSync(outFile) && fs.statSync(outFile).size > 100 ? done() : done(new Error('The browser could not create the PDF.')); });
  });
}
