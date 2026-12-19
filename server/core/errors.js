/** Expected failures are typed so the UI can show clear messages (no stack traces). */
export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const badRequest = (msg, details) => new HttpError(400, 'bad_request', msg, details);
export const notFound = (what = 'Item') => new HttpError(404, 'not_found', `${what} not found`);
export const conflict = (msg, details) => new HttpError(409, 'conflict', msg, details);
export const unprocessable = (msg, details) => new HttpError(422, 'invalid', msg, details);

export function requireString(v, name, { max = 10000, allowEmpty = false } = {}) {
  if (typeof v !== 'string') throw badRequest(`${name} must be text`);
  const t = v.trim();
  if (!allowEmpty && !t) throw badRequest(`${name} is required`);
  if (t.length > max) throw badRequest(`${name} is too long (max ${max} characters)`);
  return t;
}
