import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppContext } from '../server/infrastructure/appContext.js';
import { createMythosServer } from '../server/index.js';

export function tempRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-test-')); }

/** Starts a real server on a random port against a temp data root; returns an API client. */
export async function startTestServer() {
  const root = tempRoot();
  const app = new AppContext(root);
  // Pick a random port and retry if it happens to be taken (other test files run in parallel; CI machines have busy ports).
  let port, server, token;
  for (let attempt = 0; ; attempt++) {
    port = 20000 + Math.floor(Math.random() * 20000);
    ({ server, token } = createMythosServer(app, { port }));
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
      break;
    } catch (e) {
      try { server.close(); } catch { /* never listened */ }
      if (e.code !== 'EADDRINUSE' || attempt >= 30) throw e;
    }
  }
  const origin = `http://localhost:${port}`;
  const headers = (extra = {}) => ({ Cookie: `mythos_token=${token}`, 'X-Mythos': '1', ...extra });
  async function call(method, url, body, opts = {}) {
    const res = await fetch(origin + url, { method, headers: headers(body !== undefined && !opts.raw ? { 'Content-Type': 'application/json', ...(opts.headers || {}) } : opts.headers || {}), body: body === undefined ? undefined : opts.raw ? body : JSON.stringify(body) });
    const text = await res.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, res };
  }
  return {
    app, root, port, origin, token, call,
    get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b), put: (u, b = {}) => call('PUT', u, b), patch: (u, b = {}) => call('PATCH', u, b), del: (u, b = {}) => call('DELETE', u, b),
    async close() { server.close(); app.shutdown(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}
