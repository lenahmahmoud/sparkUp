import { describe, expect, it } from 'vitest';
import {
  getCompatibility,
  getStartupMatchSummary,
  hash,
} from '../../src/services/matching/index.js';

const STARTUP_ID = '507f1f77bcf86cd799439011';

function viewerWithScore(score) {
  for (let index = 0; index < 10000; index += 1) {
    const viewerId = `viewer-${index}`;
    const result = getCompatibility(viewerId, {
      _id: STARTUP_ID,
      profile: { basics: { category: 'FinTech' } },
    });

    if (result.score === score) return viewerId;
  }

  throw new Error(`No viewer found for score ${score}`);
}

describe('matching hash', () => {
  it('implements the canonical 32-bit unsigned djb2 hash', () => {
    expect(hash('')).toBe(5381);
    expect(hash('a')).toBe(177670);
    expect(hash('abc')).toBe(193485963);
  });

  it('always returns an unsigned 32-bit integer', () => {
    for (const input of ['', 'a', 'Apex AI', 'شركة', 'x'.repeat(500)]) {
      const value = hash(input);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(2 ** 32);
    }
  });

  it('is deterministic', () => {
    expect(hash('SparkUp')).toBe(hash('SparkUp'));
  });
});

describe('getStartupMatchSummary', () => {
  it('is deterministic and stays inside 12..51', () => {
    const first = getStartupMatchSummary({ _id: STARTUP_ID }, 10);
    const second = getStartupMatchSummary({ _id: STARTUP_ID }, 10);

    expect(second).toEqual(first);
    expect(first.matchedInvestorsCount).toBeGreaterThanOrEqual(12);
    expect(first.matchedInvestorsCount).toBeLessThanOrEqual(51);
    expect(first.source).toBe('mock');
  });

  it.each([
    [0, 'Standard'],
    [49, 'Standard'],
    [49.9, 'Standard'],
    [50, 'Enhanced'],
    [79, 'Enhanced'],
    [79.9, 'Enhanced'],
    [80, 'Premium'],
    [100, 'Premium'],
  ])('maps completion %s to %s', (completion, tier) => {
    expect(getStartupMatchSummary({ _id: STARTUP_ID }, completion)).toMatchObject({
      discoveryTier: tier,
      source: 'mock',
    });
  });
});

describe('getCompatibility', () => {
  it('is deterministic and stays inside 70..99', () => {
    const first = getCompatibility(STARTUP_ID, { _id: STARTUP_ID });
    const second = getCompatibility(STARTUP_ID, { _id: STARTUP_ID });

    expect(second).toEqual(first);
    expect(first.score).toBeGreaterThanOrEqual(70);
    expect(first.score).toBeLessThanOrEqual(99);
    expect(first.sharedNetwork).toBeNull();
    expect(first.source).toBe('mock');
  });

  it('applies the correct label boundaries', () => {
    const strong = getCompatibility(viewerWithScore(90), {
      _id: STARTUP_ID,
    });
    const good = getCompatibility(viewerWithScore(89), {
      _id: STARTUP_ID,
    });
    const goodBoundary = getCompatibility(viewerWithScore(80), {
      _id: STARTUP_ID,
    });
    const potential = getCompatibility(viewerWithScore(79), {
      _id: STARTUP_ID,
    });

    expect(strong.label).toBe('Strong match');
    expect(good.label).toBe('Good match');
    expect(goodBoundary.label).toBe('Good match');
    expect(potential.label).toBe('Potential match');
  });

  it('uses the category in the explanation', () => {
    const result = getCompatibility('viewer-1', {
      _id: STARTUP_ID,
      profile: { basics: { category: 'FinTech', stage: 'idea' } },
    });

    expect(result.explanation).toBe(
      "Based on your profile and this startup's FinTech focus."
    );
  });

  it('falls back to the stage when category is absent', () => {
    const result = getCompatibility('viewer-1', {
      _id: STARTUP_ID,
      profile: { basics: { category: null, stage: 'launched' } },
    });

    expect(result.explanation).toBe(
      "Based on your profile and this startup's launched focus."
    );
  });
});
