import fs from 'node:fs';
import path from 'node:path';

/** Structured JSON-lines logger with simple size-based rotation (2 MB x 5 files). */
export function createLogger(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'mythos.log');
  const MAX = 2 * 1024 * 1024;
  function rotate() {
    try {
      if (!fs.existsSync(file) || fs.statSync(file).size < MAX) return;
      for (let i = 4; i >= 1; i--) {
        const from = `${file}.${i}`;
        if (fs.existsSync(from)) fs.renameSync(from, `${file}.${i + 1}`);
      }
      fs.renameSync(file, `${file}.1`);
    } catch { /* logging must never crash the app */ }
  }
  function write(level, msg, data) {
    const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...data });
    try { rotate(); fs.appendFileSync(file, line + '\n'); } catch { /* ignore */ }
    if (level === 'error' || process.env.MYTHOS_VERBOSE) console.error(line);
  }
  return {
    file,
    info: (m, d) => write('info', m, d),
    warn: (m, d) => write('warn', m, d),
    error: (m, d) => write('error', m, d),
  };
}
