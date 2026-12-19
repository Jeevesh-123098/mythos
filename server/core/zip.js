import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { badRequest } from './errors.js';

/**
 * Minimal ZIP writer/reader (store/deflate, no zip64, no encryption) so backups
 * and exports are normal .zip files that users can open with any tool.
 * The reader refuses path-traversal entry names.
 */
const crc32 = (buf) => zlib.crc32(buf) >>> 0;

function dosTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

export class ZipWriter {
  constructor(fileOrStream) {
    this.fd = typeof fileOrStream === 'string' ? fs.openSync(fileOrStream, 'w') : fileOrStream;
    this.offset = 0;
    this.entries = [];
  }
  _write(buf) { fs.writeSync(this.fd, buf); this.offset += buf.length; }
  addBuffer(name, buf, mtime) {
    name = name.replaceAll('\\', '/');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(buf);
    let method = 8;
    let data = zlib.deflateRawSync(buf);
    if (data.length >= buf.length) { method = 0; data = buf; }
    const { time, date } = dosTime(mtime);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6);
    h.writeUInt16LE(method, 8); h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(buf.length, 22);
    h.writeUInt16LE(nameBuf.length, 26); h.writeUInt16LE(0, 28);
    const localOffset = this.offset;
    this._write(h); this._write(nameBuf); this._write(data);
    this.entries.push({ nameBuf, crc, method, time, date, csize: data.length, usize: buf.length, localOffset });
  }
  addFile(name, filePath) { this.addBuffer(name, fs.readFileSync(filePath), fs.statSync(filePath).mtime); }
  close() {
    const cdStart = this.offset;
    for (const e of this.entries) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8);
      c.writeUInt16LE(e.method, 10); c.writeUInt16LE(e.time, 12); c.writeUInt16LE(e.date, 14);
      c.writeUInt32LE(e.crc, 16); c.writeUInt32LE(e.csize, 20); c.writeUInt32LE(e.usize, 24);
      c.writeUInt16LE(e.nameBuf.length, 28); c.writeUInt32LE(e.localOffset, 42);
      this._write(c); this._write(e.nameBuf);
    }
    const cdSize = this.offset - cdStart;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(this.entries.length, 8); end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(cdStart, 16);
    this._write(end);
    fs.closeSync(this.fd);
  }
}

/** Reads a zip into [{name, read()}]; verifies CRC when read. */
export function readZip(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw badRequest('This file is not a valid zip archive');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw badRequest('Zip archive is corrupt');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    entries.push({
      name,
      isDir: name.endsWith('/'),
      read() {
        const lnlen = buf.readUInt16LE(lho + 26), lelen = buf.readUInt16LE(lho + 28);
        const start = lho + 30 + lnlen + lelen;
        const raw = buf.subarray(start, start + csize);
        const out = method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
        if (crc32(out) !== crc) throw badRequest(`Checksum mismatch in "${name}" - the archive is damaged`);
        return out;
      },
    });
  }
  return entries;
}

/** Safe entry-name check: no absolute paths, drive letters, or ".." segments. */
export function isSafeRelativePath(name) {
  if (!name || name.includes('\0')) return false;
  const n = name.replaceAll('\\', '/');
  if (n.startsWith('/') || /^[a-zA-Z]:/.test(n)) return false;
  return !n.split('/').some((seg) => seg === '..');
}

/** Extract all entries to destDir, refusing unsafe paths. Returns list of written relative names. */
export function extractZip(file, destDir) {
  const written = [];
  for (const e of readZip(file)) {
    if (!isSafeRelativePath(e.name)) throw badRequest(`Unsafe path in archive: ${e.name}`);
    const target = path.join(destDir, e.name);
    if (!path.resolve(target).startsWith(path.resolve(destDir) + path.sep)) throw badRequest(`Unsafe path in archive: ${e.name}`);
    if (e.isDir) { fs.mkdirSync(target, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, e.read());
    written.push(e.name);
  }
  return written;
}
