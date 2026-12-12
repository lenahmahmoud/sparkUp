import { describe, expect, it } from 'vitest';
import { baseInvestorSlug, generateInvestorSlug } from '../../src/investor/slug.js';

describe('investor slug', () => {
  it('normalizes names and falls back for reserved/empty/arabic', () => {
    expect(baseInvestorSlug('David Chen')).toBe('david-chen');
    expect(baseInvestorSlug('محمد')).toBe('investor');
    expect(baseInvestorSlug('Me')).toBe('investor');
    expect(baseInvestorSlug('API')).toBe('investor');
    expect(baseInvestorSlug('Investors')).toBe('investor');
  });

  it('handles collisions with -2, -3 suffixes', async () => {
    const taken = new Set(['david-chen', 'david-chen-2']);
    const slug = await generateInvestorSlug('David Chen', async (s) => taken.has(s));
    expect(slug).toBe('david-chen-3');
  });

  it('enforces 40-char cap, no double hyphen, no trailing hyphen after truncation', () => {
    const long = 'a'.repeat(50);
    const slug = baseInvestorSlug(long);
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug).not.toMatch(/--/);
    expect(slug).not.toMatch(/-$/);

    // trailing hyphen after truncation case: make a name where char 40 would be a hyphen boundary
    const tricky = 'A'.repeat(39) + ' B'; // becomes 39 a's + '-' + 'b' then slice to 40 => ends with '-' before cleanup
    const slug2 = baseInvestorSlug(tricky);
    expect(slug2.length).toBeLessThanOrEqual(40);
    expect(slug2).not.toMatch(/-$/);
  });
});

describe('investor slug extra coverage (Phase 1 spec)', () => {
  it('removes accents and collapses symbols', () => {
    expect(baseInvestorSlug('José Álvarez')).toBe('jose-alvarez');
    expect(baseInvestorSlug('  A__B!!!C  ')).toBe('a-b-c');
  });

  it('generateInvestorSlug uses in-memory set sequence and respects 40-char cap with suffix', async () => {
    const taken = new Set();
    const isTaken = async (s) => taken.has(s);
    const first = await generateInvestorSlug('David Chen', isTaken);
    taken.add(first);
    const second = await generateInvestorSlug('David Chen', isTaken);
    taken.add(second);
    const third = await generateInvestorSlug('David Chen', isTaken);
    expect([first, second, third]).toEqual(['david-chen', 'david-chen-2', 'david-chen-3']);

    const longBase = 'a'.repeat(40);
    const takenLong = new Set([longBase]);
    for (let i = 2; i <= 50; i++) {
      const c = `${longBase.slice(0, 40 - String(i).length - 1).replace(/-+$/g, '')}-${i}`;
      takenLong.add(c);
    }
    const fallback = await generateInvestorSlug('a'.repeat(50), async (s) => takenLong.has(s), () => 'abc123');
    expect(fallback.length).toBeLessThanOrEqual(40);
    expect(fallback).toMatch(/^[a-z0-9-]+$/);
    expect(fallback.endsWith('-abc123')).toBe(true);
  });
});
