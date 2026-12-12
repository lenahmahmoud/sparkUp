import { describe, expect, it } from 'vitest';
import {
  duplicateKey,
  findDuplicate,
  makeInvestmentSchema,
  sortInvestments,
  summarizeInvestments,
} from '../../src/investor/investments.js';

const CURRENT_YEAR = 2026;

function validBody(overrides = {}) {
  return {
    companyName: 'Acme',
    stage: 'seed',
    investedYear: 2024,
    sectors: ['fintech'],
    ...overrides,
  };
}

describe('investment schema', () => {
  it('valid minimal body gets defaults', () => {
    const parsed = makeInvestmentSchema(CURRENT_YEAR).parse(validBody());
    expect(parsed.status).toBe('active');
    expect(parsed.roles).toEqual([]);
    expect(parsed.description).toBeNull();
    expect(parsed.websiteUrl).toBeNull();
    expect(parsed.statusNote).toBeNull();
  });

  it('rejects invalid investment values', () => {
    const schema = makeInvestmentSchema(CURRENT_YEAR);
    expect(schema.safeParse(validBody({ investedYear: 1989 })).success).toBe(false);
    expect(schema.safeParse(validBody({ investedYear: CURRENT_YEAR + 1 })).success).toBe(false);
    expect(schema.safeParse(validBody({ investedYear: 2024.5 })).success).toBe(false);
    expect(schema.safeParse(validBody({ stage: 'launched' })).success).toBe(false);
    expect(schema.safeParse(validBody({ sectors: [] })).success).toBe(false);
    expect(schema.safeParse(validBody({ sectors: ['a1', 'a2', 'a3', 'a4'] })).success).toBe(false);
    expect(schema.safeParse(validBody({ companyName: 'A' })).success).toBe(false);
    expect(schema.safeParse({ ...validBody(), extra: 'nope' }).success).toBe(false);
    expect(schema.safeParse(validBody({ roles: ['angel', 'angel'] })).success).toBe(false);
    expect(schema.safeParse(validBody({ roles: ['boss'] })).success).toBe(false);
    expect(schema.safeParse(validBody({ status: 'unknown' })).success).toBe(false);
    expect(schema.safeParse(validBody({ description: 'a'.repeat(241) })).success).toBe(false);
    expect(schema.safeParse(validBody({ websiteUrl: 'ftp://example.com' })).success).toBe(false);
  });
});

describe('investment helpers', () => {
  it('findDuplicate ignores case and repeated spaces, matches same year only, excludes exceptId', () => {
    const list = [{ id: '1', companyName: 'Acme   Labs', investedYear: 2024 }];
    expect(findDuplicate(list, { companyName: '  acme labs ', investedYear: 2024 })?.id).toBe('1');
    expect(findDuplicate(list, { companyName: 'Acme Labs', investedYear: 2023 })).toBeNull();
    expect(findDuplicate(list, { companyName: 'Acme Labs', investedYear: 2024 }, '1')).toBeNull();
  });

  it('duplicateKey normalizes name', () => {
    expect(duplicateKey({ companyName: '  Acme   Labs ', investedYear: 2024 })).toBe('acme labs|2024');
  });

  it('sortInvestments sorts newest year first and keeps insertion order on ties', () => {
    const list = [
      { id: 'a', investedYear: 2022 },
      { id: 'b', investedYear: 2024 },
      { id: 'c', investedYear: 2022 },
    ];
    expect(sortInvestments(list).map((x) => x.id)).toEqual(['b', 'a', 'c']);
  });

  it('summarizeInvestments counts exits and fastTrackEligible', () => {
    expect(summarizeInvestments([])).toEqual({ count: 0, exits: 0, fastTrackEligible: false });
    expect(
      summarizeInvestments([
        { status: 'exited' },
        { status: 'active' },
      ])
    ).toEqual({ count: 2, exits: 1, fastTrackEligible: true });
  });
});
