import { describe, expect, it } from 'vitest';
import { getInsights, getInvestorCompatibility, getInvestorMatchSummary } from '../../src/services/matching/investorMock.js';

describe('investor matching mock', () => {
  it('getInvestorMatchSummary is deterministic and respects discoverable', () => {
    const a = getInvestorMatchSummary({ investorId: 'abc123', discoverable: true });
    const b = getInvestorMatchSummary({ investorId: 'abc123', discoverable: true });
    expect(a).toEqual(b);
    expect(a.matchedStartupsCount).toBeGreaterThanOrEqual(8);
    expect(a.matchedStartupsCount).toBeLessThanOrEqual(32);
    expect(a.enabled).toBe(true);
    expect(a.source).toBe('mock');

    const off = getInvestorMatchSummary({ investorId: 'abc123', discoverable: false });
    expect(off.matchedStartupsCount).toBe(0);
    expect(off.enabled).toBe(false);
  });

  it('getInsights is deterministic and returns expected shape', () => {
    const a = getInsights({ investorId: 'abc123', sweetSpotUsd: 50000 });
    const b = getInsights({ investorId: 'abc123', sweetSpotUsd: 50000 });
    expect(a).toEqual(b);
    expect(a.ticket.sweetSpotUsd).toBe(50000);
    expect(a.ticket.medianCheckUsd).toBe(50000);
    expect(a.source).toBe('mock');
  });

  it('getInvestorCompatibility is deterministic and in range', () => {
    const a = getInvestorCompatibility('viewer1', 'investor1');
    const b = getInvestorCompatibility('viewer1', 'investor1');
    expect(a).toEqual(b);
    expect(a.score).toBeGreaterThanOrEqual(70);
    expect(a.score).toBeLessThanOrEqual(99);
    expect(a.breakdown.sectorCohesion).toBeGreaterThanOrEqual(75);
    expect(a.breakdown.sectorCohesion).toBeLessThanOrEqual(99);
    expect(a.breakdown.stageCheckFit).toBeGreaterThanOrEqual(70);
    expect(a.breakdown.stageCheckFit).toBeLessThanOrEqual(99);
    expect(['Strong match', 'Good match', 'Potential match']).toContain(a.label);
    expect(a.source).toBe('mock');
  });
});
