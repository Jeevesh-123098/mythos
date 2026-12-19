/** Fetch wrapper. Errors carry the server's typed message (never a stack trace). */
export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}

export async function request(method, url, body, opts = {}) {
  const headers = { 'X-Mythos': '1', ...(opts.headers || {}) };
  let payload;
  if (body !== undefined) {
    if (opts.raw) payload = body;
    else { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  }
  let res;
  try { res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin', signal: opts.signal }); }
  catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, 'offline', 'Cannot reach the Mythos server. Is the Mythos window still running?');
  }
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const e = data?.error || {};
    throw new ApiError(res.status, e.code || 'error', e.message || `Request failed (${res.status})`, e.details);
  }
  return data;
}

export const api = {
  get: (u, o) => request('GET', u, undefined, o),
  post: (u, b = {}, o) => request('POST', u, b, o),
  put: (u, b = {}, o) => request('PUT', u, b, o),
  patch: (u, b = {}, o) => request('PATCH', u, b, o),
  del: (u, b = {}, o) => request('DELETE', u, b, o),
  qs: (obj) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(obj || {})) if (v != null && v !== '') p.set(k, v); const s = p.toString(); return s ? `?${s}` : ''; },
};

/** World-scoped client: wapi.get('/entries') -> GET /api/worlds/<id>/entries */
export function worldApi(worldId) {
  const base = `/api/worlds/${worldId}`;
  return {
    base, id: worldId,
    get: (p, o) => api.get(base + p, o), post: (p, b, o) => api.post(base + p, b, o), put: (p, b, o) => api.put(base + p, b, o),
    patch: (p, b, o) => api.patch(base + p, b, o), del: (p, b, o) => api.del(base + p, b, o), qs: api.qs,
    assetUrl: (id) => `${base}/assets/${id}/file`,
    async upload(file) {
      return request('POST', `${base}/assets`, file, { raw: true, headers: { 'X-Filename': encodeURIComponent(file.name || 'pasted-image.png'), 'Content-Type': file.type || 'application/octet-stream' } });
    },
  };
}
