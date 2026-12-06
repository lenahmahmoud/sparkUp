import { describe, it, expect } from 'vitest';
import { baseSlug, generateUniqueSlug } from '../../src/startup/slug.js';

const several = (...taken) => async (slug) => taken.includes(slug);

describe('baseSlug', () => {
  it('converts a simple name', () => {
    expect(baseSlug('Apex AI')).toBe('apex-ai');
  });

  it('strips diacritics and punctuation', () => {
    expect(baseSlug('Café Ñandú!')).toBe('cafe-nandu');
  });

  it('falls back to startup for Arabic-only names', () => {
    expect(baseSlug('مرحبا')).toBe('startup');
  });

  it('falls back to startup for empty or missing names', () => {
    expect(baseSlug('')).toBe('startup');
    expect(baseSlug('   ')).toBe('startup');
    expect(baseSlug(null)).toBe('startup');
    expect(baseSlug(undefined)).toBe('startup');
  });

  it('rejects reserved slugs', () => {
    expect(baseSlug('Me')).toBe('startup');
    expect(baseSlug('API')).toBe('startup');
    expect(baseSlug('admin')).toBe('startup');
    expect(baseSlug('startups')).toBe('startup');
  });

  it('caps the slug at 40 characters', () => {
    const slug = baseSlug('a'.repeat(100));
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug).toBe('a'.repeat(40));
  });

  it('removes leading and trailing hyphens', () => {
    expect(baseSlug('  --Apex AI--  ')).toBe('apex-ai');
    expect(baseSlug('!!!Hello!!!')).toBe('hello');
  });

  it('turns separators into single hyphens', () => {
    expect(baseSlug('Apex   AI / Robotics')).toBe('apex-ai-robotics');
  });
});

describe('generateUniqueSlug', () => {
  it('returns the base slug when it is free', async () => {
    expect(await generateUniqueSlug('Apex AI', several())).toBe('apex-ai');
  });

  it('returns base-2 when only the base is taken', async () => {
    expect(await generateUniqueSlug('Apex AI', several('apex-ai'))).toBe('apex-ai-2');
  });

  it('returns apex-ai-3 when base and -2 are taken', async () => {
    expect(await generateUniqueSlug('Apex AI', several('apex-ai', 'apex-ai-2'))).toBe('apex-ai-3');
  });

  it('keeps trying suffixes through -50', async () => {
    const taken = ['apex-ai', ...Array.from({ length: 48 }, (_, i) => `apex-ai-${i + 2}`)];
    expect(taken).toHaveLength(49);
    expect(await generateUniqueSlug('Apex AI', several(...taken))).toBe('apex-ai-50');
  });

  it('uses the injected random suffix after 50 collisions', async () => {
    const taken = ['apex-ai', ...Array.from({ length: 49 }, (_, i) => `apex-ai-${i + 2}`)];
    const result = await generateUniqueSlug('Apex AI', several(...taken), () => 'abc123');
    expect(result).toBe('apex-ai-abc123');
  });

  it('measures the collision suffix against the 40-character limit', async () => {
    const longName = 'a'.repeat(40);
    const taken = [longName];
    const result = await generateUniqueSlug(longName, several(...taken));
    expect(result).toBe(`${'a'.repeat(38)}-2`);
    expect(result.length).toBeLessThanOrEqual(40);
  });

  it('falls back to startup for a reserved name', async () => {
    expect(await generateUniqueSlug('Me', several())).toBe('startup');
    expect(await generateUniqueSlug('API', several('startup'))).toBe('startup-2');
  });

  it('supports an async isTaken callback', async () => {
    const isTaken = async (slug) => slug === 'apex-ai';
    expect(await generateUniqueSlug('Apex AI', isTaken)).toBe('apex-ai-2');
  });
});
