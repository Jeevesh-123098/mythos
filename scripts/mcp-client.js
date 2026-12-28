import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

// Minimal sequential client for the demo and integration tests.
export async function connect(flags, env = process.env) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning',
    fileURLToPath(new URL('../server/mcp.js', import.meta.url)), ...flags],
    { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  async function request(method, params = {}) {
    send({ id: ++id, method, params });
    const { value, done } = await lines.next();
    if (done) throw Error('MCP server exited');
    const reply = JSON.parse(value);
    if (reply.id !== id || reply.error) throw Error(reply.error?.message || 'Unexpected reply');
    return reply.result;
  }
  const hello = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'mythos-demo', version: '1' } });
  send({ method: 'notifications/initialized' });
  return { hello, request,
    async call(name, args = {}) {
      const r = await request('tools/call', { name, arguments: args });
      if (r.isError) throw Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    },
    async close() {
      const ended = once(child, 'close');
      child.stdin.end();
      await ended;
    },
  };
}
