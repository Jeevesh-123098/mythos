import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

/** Finds Edge / Chrome / Chromium for headless PDF printing. MYTHOS_BROWSER overrides. */
let cached;
export function findBrowser() {
  if (cached !== undefined && cached && fs.existsSync(cached)) return cached;
  const exists = (list) => list.find((p) => p && fs.existsSync(p)) || null;
  const known = [];
  if (process.env.MYTHOS_BROWSER) known.push(process.env.MYTHOS_BROWSER);
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  for (const b of pf) known.push(path.join(b, 'Microsoft/Edge/Application/msedge.exe'), path.join(b, 'Google/Chrome/Application/chrome.exe'));
  known.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  let hit = exists(known);
  if (!hit) { // slower lookups (each spawns a process, which is very slow on Windows) only when the usual places failed
    const viaPath = [];
    for (const n of ['microsoft-edge', 'microsoft-edge-stable', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
      const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [n], { encoding: 'utf8' });
      if (r.status === 0) viaPath.push(r.stdout.split(/\r?\n/)[0].trim());
    }
    hit = exists(viaPath);
  }
  if (!hit) {
    const cache = [];
    try { const dir = path.join(os.homedir(), '.cache/ms-playwright'); for (const d of fs.readdirSync(dir).filter((x) => x.startsWith('chromium-')).sort().reverse()) cache.push(path.join(dir, d, 'chrome-linux/chrome'), path.join(dir, d, 'chrome-linux64/chrome')); } catch { /* none */ }
    hit = exists(cache);
  }
  cached = hit;
  return hit;
}

export function htmlToPdf(html, outFile, { timeoutMs = 60000 } = {}) {
  const browser = findBrowser();
  if (!browser) { const e = new Error('No Edge or Chrome was found to make the PDF.'); e.code = 'NO_BROWSER'; return Promise.reject(e); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-pdf-')), page = path.join(dir, 'print.html');
  fs.writeFileSync(page, html);
  const args = ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', `--user-data-dir=${path.join(dir, 'profile')}`, `--print-to-pdf=${outFile}`, '--allow-file-access-from-files'];
  if (process.platform === 'linux') args.push('--no-sandbox');
  args.push(`file://${page.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:')}`);
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows may still hold the profile briefly; the OS temp cleaner gets it */ } };
  const ready = () => fs.existsSync(outFile) && fs.statSync(outFile).size > 100;
  return new Promise((resolve, reject) => {
    let finished = false;
    const p = spawn(browser, args, { stdio: 'ignore', windowsHide: true });
    const done = (err) => { if (finished) return; finished = true; clearTimeout(timer); clearInterval(poll); setTimeout(cleanup, 500); err ? reject(err) : resolve(); };
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* already gone */ } done(new Error('The PDF took too long to create.')); }, timeoutMs);
    // Edge/Chrome on Windows can hand off to another process and exit early, so wait for the file itself.
    const poll = setInterval(() => { if (ready()) setTimeout(() => done(), 300); }, 250);
    p.on('error', (e) => done(e));
    p.on('exit', () => setTimeout(() => (ready() ? done() : done(new Error('The browser could not create the PDF.'))), 1500));
  });
}
