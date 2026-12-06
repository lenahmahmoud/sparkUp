import { RESERVED_SLUGS } from './constants.js';

export function baseSlug(name) {
  const s = String(name ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')   // strip diacritics
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')                         // non-latin (e.g. Arabic) collapses to '-'
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return !s || RESERVED_SLUGS.has(s) ? 'startup' : s;
}

/** isTaken(slug) -> Promise<boolean>. Tries base, base-2 ... base-50, then base-<random>. */
export async function generateUniqueSlug(name, isTaken, rand = () => Math.random().toString(36).slice(2, 8)) {
  const base = baseSlug(name);
  if (!(await isTaken(base))) return base;
  for (let i = 2; i <= 50; i++) {
    const c = `${base.slice(0, 40 - String(i).length - 1).replace(/-+$/g, '')}-${i}`;
    if (!(await isTaken(c))) return c;
  }
  return `${base.slice(0, 33).replace(/-+$/g, '')}-${rand()}`;
}
