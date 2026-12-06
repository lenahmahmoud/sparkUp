import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { env } from '../../config/env.js';

const KINDS = new Set(['deck', 'logo']);
const EXT_PATTERN = /^\.[a-z0-9]+$/i;

function storageRoot() {
  return path.resolve(env.UPLOAD_DIR);
}

/**
 * Resolve a storage key to an absolute path and prove it stays inside the
 * storage root. Both path boundaries and the allowed kind prefix are checked.
 */
function resolveKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.includes('\0')) {
    throw new Error('Invalid storage key');
  }

  // Treat backslashes as separators so a Windows-style traversal key cannot
  // slip past the check on a POSIX host or vice versa.
  const normalized = key.replace(/\\/g, '/');

  if (
    path.isAbsolute(normalized) ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.startsWith('//')
  ) {
    throw new Error('Invalid storage key');
  }

  const parts = normalized.split('/');

  if (
    parts.length < 2 ||
    parts.some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new Error('Invalid storage key');
  }

  if (!KINDS.has(parts[0])) {
    throw new Error('Invalid storage key');
  }

  const root = storageRoot();
  const resolved = path.resolve(root, normalized);
  const relative = path.relative(root, resolved);

  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Invalid storage key');
  }

  return resolved;
}

export async function save(buffer, { kind, ext } = {}) {
  if (!Buffer.isBuffer(buffer)) {
    throw new TypeError('buffer must be a Buffer');
  }

  if (!KINDS.has(kind)) {
    throw new Error('Invalid storage kind');
  }

  if (typeof ext !== 'string' || !EXT_PATTERN.test(ext)) {
    throw new Error('Invalid storage extension');
  }

  const key = `${kind}/${randomUUID()}${ext.toLowerCase()}`;
  const target = resolveKey(key);

  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, buffer, { flag: 'wx' });

  return { key };
}

export async function read(key) {
  return fs.readFile(resolveKey(key));
}

export async function remove(key) {
  const target = resolveKey(key);

  try {
    await fs.unlink(target);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
}
