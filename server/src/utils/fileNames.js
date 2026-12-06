import path from 'node:path';

const MAX_DISPLAY_NAME = 120;

/**
 * Produce a safe display name. This value is never used as a storage path.
 */
export function normalizeDisplayName(originalName, fallback) {
  const raw =
    typeof originalName === 'string'
      ? originalName.replace(/\\/g, '/')
      : '';
  const base = path.basename(raw);

  const cleaned = base
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const truncated = [...cleaned].slice(0, MAX_DISPLAY_NAME).join('').trim();

  return truncated || fallback;
}

function encodeRFC5987(value) {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function contentDisposition(type, filename) {
  return `${type}; filename*=UTF-8''${encodeRFC5987(filename)}`;
}
