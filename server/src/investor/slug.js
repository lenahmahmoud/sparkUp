import { RESERVED_SLUGS } from '../startup/constants.js';   // EXISTING file: imported only, never edited

const RESERVED = new Set([...RESERVED_SLUGS, 'me', 'api', 'photo', 'investor', 'investors']);

export function baseInvestorSlug(name) {
  const s = String(name ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40).replace(/-+$/g, '');
  return !s || RESERVED.has(s) ? 'investor' : s;
}

/** isTaken(slug) -> Promise<boolean>. base, base-2 ... base-50, then a random suffix. */
export async function generateInvestorSlug(name, isTaken, rand = () => Math.random().toString(36).slice(2, 8)) {
  const base = baseInvestorSlug(name);
  if (!(await isTaken(base))) return base;
  for (let i = 2; i <= 50; i++) {
    const c = `${base.slice(0, 40 - String(i).length - 1).replace(/-+$/g, '')}-${i}`;
    if (!(await isTaken(c))) return c;
  }
  return `${base.slice(0, 33).replace(/-+$/g, '')}-${rand()}`;
}
