import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { PORT, HOST, defaultDataRoot, APP_VERSION } from './config.js';
import { Router } from './core/router.js';
import { HttpError } from './core/errors.js';
import { AppContext } from './infrastructure/appContext.js';
import modules from './modules/index.js';

const WEB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

export function buildRouter(app) {
  const router = new Router();
  router.get('/api/app', () => ({ name: 'Mythos', version: APP_VERSION, dataRoot: app.root, logFile: app.logger.file, settings: app.getSettings() }));
  for (const m of modules) m.register(router, app);
  return router;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'too_large', 'The request is too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function createMythosServer(app, { port = PORT } = {}) {
  const router = buildRouter(app);
  const token = randomBytes(24).toString('hex');
  const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);

  const sendJson = (res, status, data) => {
    const body = JSON.stringify(data);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  };

  async function handleApi(req, res, url) {
    const cookie = req.headers.cookie || '';
    const okToken = cookie.split(/;\s*/).includes(`mythos_token=${token}`);
    if (!okToken) throw new HttpError(403, 'forbidden', 'Missing or invalid session. Reload the Mythos page.');
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-mythos'] !== '1') throw new HttpError(403, 'forbidden', 'Missing request header');
    const found = router.match(req.method, url.pathname);
    if (!found) throw new HttpError(404, 'not_found', 'Unknown API endpoint');
    let body = {}, raw = null;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const ct = req.headers['content-type'] || '';
      if (ct.includes('application/json')) {
        const buf = await readBody(req, 25 * 1024 * 1024);
        if (buf.length) { try { body = JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'bad_json', 'Request body is not valid JSON'); } }
      } else raw = await readBody(req, 210 * 1024 * 1024);
    }
    const ctx = {
      req, res, app, params: found.params, body, raw,
      query: Object.fromEntries(url.searchParams),
      get world() { return app.openWorld(found.params.wid); },
      get db() { return app.openWorld(found.params.wid).db; },
    };
    const out = await found.route.handler(ctx);
    if (res.writableEnded) return;
    if (out === undefined) { res.writeHead(204); res.end(); return; }
    if (out && typeof out.__stream === 'function') { await out.__stream(res); if (!res.writableEnded) res.end(); return; }
    if (out && typeof out.__html === 'string') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'self'" });
      res.end(out.__html); return;
    }
    if (out && out.__file) {
      const stat = fs.statSync(out.__file);
      const headers = { 'Content-Type': out.type || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' };
      if (out.download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(out.download)}`;
      res.writeHead(200, headers);
      fs.createReadStream(out.__file).pipe(res);
      return;
    }
    sendJson(res, 200, out);
  }

  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const abs = path.resolve(WEB_DIR, '.' + rel);
    if (!abs.startsWith(WEB_DIR + path.sep) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
    const headers = { 'Content-Type': TYPES[path.extname(abs)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (rel === '/index.html') {
      headers['Set-Cookie'] = `mythos_token=${token}; HttpOnly; SameSite=Strict; Path=/`;
      headers['Content-Security-Policy'] = CSP;
    }
    res.writeHead(200, headers);
    fs.createReadStream(abs).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    try {
      if (!allowedHosts.has(req.headers.host || '')) throw new HttpError(403, 'forbidden', 'Unexpected host');
      const origin = req.headers.origin;
      if (origin && ![`http://localhost:${port}`, `http://127.0.0.1:${port}`].includes(origin)) throw new HttpError(403, 'forbidden', 'Cross-origin requests are not allowed');
      if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
      else serveStatic(req, res, url);
    } catch (e) {
      if (res.headersSent) { res.end(); return; }
      if (e instanceof HttpError) return sendJson(res, e.status, { error: { code: e.code, message: e.message, details: e.details } });
      app.logger.error('unhandled error', { url: req.url, method: req.method, message: e.message, stack: e.stack });
      sendJson(res, 500, { error: { code: 'internal', message: 'Something went wrong. Your data was not changed by this action. Details were written to the log file.' } });
    }
  });
  server.on('close', () => { for (const m of modules) m.stop?.(app); });
  for (const m of modules) m.start?.(app);
  return { server, token };
}

function openBrowser(url) {
  if (process.env.MYTHOS_NO_OPEN) return;
  try {
    if (process.platform === 'win32') {
      // Edge ships with Windows: --app gives a chromeless, desktop-style window. Falls back to the default browser.
      const child = spawn('cmd', ['/c', 'start', '', 'msedge', `--app=${url}`], { detached: true, stdio: 'ignore' });
      child.on('error', () => spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }));
      child.unref();
    } else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  } catch { /* the URL is printed below anyway */ }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = defaultDataRoot();
  const url = `http://localhost:${PORT}/`;
  const app = new AppContext(root);
  const { server } = createMythosServer(app);
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') { console.log(`Mythos already seems to be running on port ${PORT}. Opening it...`); openBrowser(url); process.exit(0); }
    console.error('Could not start the server:', e.message); process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    console.log(`\n  Mythos ${APP_VERSION} is running at ${url}`);
    console.log(`  Your worlds are stored in: ${root}`);
    console.log('  Keep this window open while you use Mythos. Press Ctrl+C (or use Quit inside the app) to stop.\n');
    openBrowser(url);
  });
  const stop = () => { console.log('Closing worlds and shutting down...'); server.close(); app.shutdown(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  app.requestShutdown = stop;
}
