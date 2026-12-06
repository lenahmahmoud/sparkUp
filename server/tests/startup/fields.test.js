import { describe, it, expect } from 'vitest';
import {
  FIELDS,
  FIELD_INDEX,
  GROUPS,
  AI_FIELD_KEYS,
  normalizeProfile,
  profileDefaults,
  patchSchema,
  isSafeHttpUrl,
  isFilled,
  hostOf,
  missingRequired,
  crossFieldIssues,
  computeCompletion,
  planPatch,
  sanitizeAiResult,
  planApply,
  reviewCounts,
} from '../../src/startup/fields.js';

const valid = (body) => patchSchema.safeParse(body);

describe('field registry', () => {
  it('contains exactly 65 fields', () => {
    expect(Object.keys(FIELD_INDEX)).toHaveLength(65);
  });

  it('contains exactly 23 AI-trackable fields', () => {
    expect(AI_FIELD_KEYS).toHaveLength(23);
  });

  it('has no duplicate keys across groups', () => {
    const total = GROUPS.reduce((n, g) => n + Object.keys(FIELDS[g]).length, 0);
    expect(total).toBe(Object.keys(FIELD_INDEX).length);
  });

  it('exposes the expected groups', () => {
    expect(GROUPS).toEqual([
      'basics',
      'problemSolution',
      'market',
      'businessModel',
      'traction',
      'funding',
      'techTeam',
      'website',
      'links',
      'company',
      'leadership',
    ]);
  });
});

describe('normalizeProfile', () => {
  it('returns every group and field for an empty profile', () => {
    const profile = normalizeProfile({});
    for (const g of GROUPS) {
      expect(profile[g]).toBeTypeOf('object');
      for (const k of Object.keys(FIELDS[g])) {
        expect(profile[g]).toHaveProperty(k);
      }
    }
  });

  it('uses the registry defaults (arrays, booleans, null)', () => {
    const profile = normalizeProfile({});
    for (const g of GROUPS) {
      for (const [k, d] of Object.entries(FIELDS[g])) {
        expect(profile[g][k]).toEqual(d.default);
      }
    }
    expect(profile.market.revenueModel).toEqual([]);
    expect(profile.funding.seekingInvestment).toBe(false);
    expect(profile.techTeam.seekingTechTeam).toBe(false);
    expect(profile.basics.name).toBeNull();
    expect(profile.basics.stage).toBeNull();
  });

  it('preserves supplied values on a partial profile', () => {
    const profile = normalizeProfile({ basics: { name: 'Apex AI' } });
    expect(profile.basics.name).toBe('Apex AI');
    expect(profile.basics.category).toBeNull();
    expect(profile.market.revenueModel).toEqual([]);
  });

  it('provides the correct default domain verification object', () => {
    expect(normalizeProfile({}).website.domainVerification).toEqual({
      status: 'unverified',
      host: null,
      recordHost: null,
      recordValue: null,
      checkedAt: null,
      verifiedAt: null,
    });
  });

  it('merges a partial domain verification object', () => {
    const profile = normalizeProfile({ website: { domainVerification: { status: 'verified', host: 'apexai.io' } } });
    expect(profile.website.domainVerification).toEqual({
      status: 'verified',
      host: 'apexai.io',
      recordHost: null,
      recordValue: null,
      checkedAt: null,
      verifiedAt: null,
    });
  });

  it('does not share mutable array defaults between calls', () => {
    const a = profileDefaults();
    a.market.revenueModel.push('SaaS');
    expect(profileDefaults().market.revenueModel).toEqual([]);
  });
});

describe('patchSchema', () => {
  it('accepts a valid single field', () => {
    const r = valid({ basics: { name: 'Apex AI' } });
    expect(r.success).toBe(true);
    expect(r.data.basics.name).toBe('Apex AI');
  });

  it('rejects unknown groups', () => {
    expect(valid({ evil: { name: 'x' } }).success).toBe(false);
  });

  it('rejects unknown fields', () => {
    expect(valid({ basics: { evil: 'x' } }).success).toBe(false);
  });

  it('rejects an empty body', () => {
    expect(valid({}).success).toBe(false);
  });

  it('rejects an empty group', () => {
    expect(valid({ basics: {} }).success).toBe(false);
  });

  it('accepts null for nullable fields', () => {
    expect(valid({ basics: { name: null } }).success).toBe(true);
  });

  it('rejects null for booleans', () => {
    expect(valid({ funding: { seekingInvestment: null } }).success).toBe(false);
    expect(valid({ techTeam: { seekingTechTeam: null } }).success).toBe(false);
  });

  it('rejects null for arrays', () => {
    expect(valid({ market: { revenueModel: null } }).success).toBe(false);
  });

  it('accepts nullable complex fields as null', () => {
    expect(valid({ market: { icp: null } }).success).toBe(true);
    expect(valid({ funding: { previousFunding: null } }).success).toBe(true);
  });
});

describe('strings and enums', () => {
  it('rejects control characters', () => {
    expect(valid({ basics: { name: 'Apex\u0000AI' } }).success).toBe(false);
    expect(valid({ basics: { name: 'Apex\u001FAI' } }).success).toBe(false);
  });

  it('trims strings', () => {
    const r = valid({ basics: { name: '  Apex AI  ' } });
    expect(r.success).toBe(true);
    expect(r.data.basics.name).toBe('Apex AI');
  });

  it('rejects a name longer than 80 characters', () => {
    expect(valid({ basics: { name: 'a'.repeat(81) } }).success).toBe(false);
  });

  it('accepts a 200-character one-line description', () => {
    expect(valid({ basics: { oneLineDescription: 'a'.repeat(200) } }).success).toBe(true);
  });

  it('rejects a 201-character one-line description', () => {
    expect(valid({ basics: { oneLineDescription: 'a'.repeat(201) } }).success).toBe(false);
  });

  it('treats enums as case-sensitive', () => {
    expect(valid({ basics: { stage: 'mvp' } }).success).toBe(true);
    expect(valid({ basics: { stage: 'MVP' } }).success).toBe(false);
    expect(valid({ basics: { stage: 'bogus' } }).success).toBe(false);
  });

  it('validates employee ranges and collaboration types', () => {
    expect(valid({ company: { employeesRange: '11-50' } }).success).toBe(true);
    expect(valid({ company: { employeesRange: '11–50' } }).success).toBe(false);
    expect(valid({ techTeam: { collaborationTypes: ['full_time', 'part_time'] } }).success).toBe(true);
    expect(valid({ techTeam: { collaborationTypes: ['full_time', 'full_time'] } }).success).toBe(false);
  });
});

describe('URLs', () => {
  it('accepts valid HTTP and HTTPS URLs', () => {
    expect(isSafeHttpUrl('https://apexai.io')).toBe(true);
    expect(isSafeHttpUrl('http://a.co/x?y=1')).toBe(true);
    expect(valid({ links: { linkedinUrl: 'https://apexai.io/company' } }).success).toBe(true);
  });

  it('rejects unsafe protocols', () => {
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('ftp://apexai.io')).toBe(false);
  });

  it('rejects credentials in URLs', () => {
    expect(isSafeHttpUrl('https://user:pass@apexai.io')).toBe(false);
  });

  it('rejects localhost and IP addresses', () => {
    expect(isSafeHttpUrl('http://localhost')).toBe(false);
    expect(isSafeHttpUrl('https://192.168.1.1')).toBe(false);
    expect(isSafeHttpUrl('https://[::1]')).toBe(false);
  });

  it('rejects bare domains without a protocol', () => {
    expect(isSafeHttpUrl('apexai.io')).toBe(false);
  });

  it('rejects URLs longer than 300 characters', () => {
    const longUrl = `https://${'a'.repeat(300)}.com`;
    expect(valid({ links: { linkedinUrl: longUrl } }).success).toBe(false);
  });
});

describe('TAM / SAM / SOM', () => {
  it('rejects an object with neither amount nor description', () => {
    expect(valid({ market: { tam: { amountUsd: null, description: null } } }).success).toBe(false);
  });

  it('accepts a description-only object', () => {
    expect(valid({ market: { sam: { amountUsd: null, description: 'Enterprise SaaS' } } }).success).toBe(true);
  });

  it('accepts an integer amount', () => {
    expect(valid({ market: { tam: { amountUsd: 5e9, description: null } } }).success).toBe(true);
  });

  it('rejects a floating-point amount', () => {
    expect(valid({ market: { tam: { amountUsd: 5.5, description: null } } }).success).toBe(false);
  });

  it('rejects unknown keys in the object', () => {
    expect(valid({ market: { tam: { amountUsd: 1, description: null, extra: true } } }).success).toBe(false);
  });
});

describe('useOfFundsAllocation', () => {
  it('accepts percentages that total 100', () => {
    expect(valid({
      funding: { useOfFundsAllocation: [{ label: 'Hiring', percent: 60 }, { label: 'R&D', percent: 40 }] },
    }).success).toBe(true);
  });

  it('rejects percentages that do not total 100', () => {
    expect(valid({
      funding: { useOfFundsAllocation: [{ label: 'Hiring', percent: 60 }, { label: 'R&D', percent: 30 }] },
    }).success).toBe(false);
  });

  it('accepts an empty array', () => {
    expect(valid({ funding: { useOfFundsAllocation: [] } }).success).toBe(true);
  });

  it('rejects more than six items', () => {
    const items = Array.from({ length: 7 }, (_, i) => ({ label: `Item ${i}`, percent: 100 / 7 }));
    expect(valid({ funding: { useOfFundsAllocation: items } }).success).toBe(false);
  });
});

describe('mrrHistory', () => {
  it('rejects duplicate months', () => {
    expect(valid({
      traction: { mrrHistory: [{ month: '2025-01', mrrUsd: 10 }, { month: '2025-01', mrrUsd: 20 }] },
    }).success).toBe(false);
  });

  it('rejects invalid month values', () => {
    expect(valid({ traction: { mrrHistory: [{ month: '2025-13', mrrUsd: 10 }] } }).success).toBe(false);
    expect(valid({ traction: { mrrHistory: [{ month: '2025-00', mrrUsd: 10 }] } }).success).toBe(false);
    expect(valid({ traction: { mrrHistory: [{ month: '2025-1', mrrUsd: 10 }] } }).success).toBe(false);
  });

  it('accepts a valid history', () => {
    expect(valid({
      traction: { mrrHistory: [{ month: '2025-01', mrrUsd: 10 }, { month: '2025-02', mrrUsd: 20 }] },
    }).success).toBe(true);
  });

  it('rejects more than twelve items', () => {
    const months = [
      ...Array.from({ length: 12 }, (_, i) => `2024-${String(i + 1).padStart(2, '0')}`),
      '2025-01',
    ];
    const history = months.map((month) => ({ month, mrrUsd: 1 }));
    expect(valid({ traction: { mrrHistory: history } }).success).toBe(false);
  });
});

describe('isFilled and hostOf helpers', () => {
  it('treats zero and false as filled', () => {
    expect(isFilled(0)).toBe(true);
    expect(isFilled(false)).toBe(true);
  });

  it('treats null, empty strings and empty arrays as not filled', () => {
    expect(isFilled(null)).toBe(false);
    expect(isFilled(undefined)).toBe(false);
    expect(isFilled('   ')).toBe(false);
    expect(isFilled([])).toBe(false);
    expect(isFilled({})).toBe(false);
  });

  it('returns the lowercase host', () => {
    expect(hostOf('https://ApexAI.io/path')).toBe('apexai.io');
    expect(hostOf('not a url')).toBeNull();
  });
});

describe('missingRequired', () => {
  it('lists the seven base required fields on an empty profile', () => {
    const missing = missingRequired(normalizeProfile({}));
    expect(missing.map((m) => m.key)).toEqual([
      'name',
      'oneLineDescription',
      'category',
      'stage',
      'problemStatement',
      'proposedSolution',
      'targetAudience',
    ]);
    expect(missing.every((m) => typeof m.group === 'string')).toBe(true);
  });

  it('adds funding requirements when seeking investment', () => {
    const profile = normalizeProfile({ funding: { seekingInvestment: true } });
    const keys = missingRequired(profile).map((m) => m.key);
    expect(keys).toContain('amountRequestedUsd');
    expect(keys).toContain('equityOfferedPercent');
  });

  it('adds tech-team requirements when seeking a technical team', () => {
    const profile = normalizeProfile({ techTeam: { seekingTechTeam: true } });
    const keys = missingRequired(profile).map((m) => m.key);
    expect(keys).toContain('collaborationTypes');
    expect(keys).toContain('compensationType');
  });

  it('removes conditional requirements once filled', () => {
    const profile = normalizeProfile({
      funding: { seekingInvestment: true, amountRequestedUsd: 1, equityOfferedPercent: 10 },
    });
    const keys = missingRequired(profile).map((m) => m.key);
    expect(keys).not.toContain('amountRequestedUsd');
    expect(keys).not.toContain('equityOfferedPercent');
  });
});

describe('crossFieldIssues', () => {
  it('flags committed funding above the requested amount', () => {
    const issues = crossFieldIssues({ funding: { amountRequestedUsd: 100, committedUsd: 150 } });
    expect(issues).toEqual([
      { key: 'funding.committedUsd', message: 'Committed amount cannot exceed the amount requested' },
    ]);
  });

  it('accepts committed funding at or below the requested amount', () => {
    expect(crossFieldIssues({ funding: { amountRequestedUsd: 100, committedUsd: 100 } })).toEqual([]);
    expect(crossFieldIssues({ funding: { amountRequestedUsd: 100, committedUsd: 50 } })).toEqual([]);
  });

  it('does not flag when either value is absent', () => {
    expect(crossFieldIssues({ funding: { amountRequestedUsd: 100 } })).toEqual([]);
    expect(crossFieldIssues({ funding: { committedUsd: 500 } })).toEqual([]);
    expect(crossFieldIssues({})).toEqual([]);
  });
});

describe('planPatch', () => {
  it('produces a dotted $set path for a changed value', () => {
    const current = normalizeProfile({});
    const { set, touched } = planPatch({ basics: { name: 'Apex AI' } }, current);
    expect(set['profile.basics.name']).toBe('Apex AI');
    expect(touched).toContain('name');
  });

  it('writes confirmed/user metadata for a changed AI field', () => {
    const current = normalizeProfile({});
    const { set } = planPatch({ basics: { name: 'Apex AI' } }, current);
    expect(set['fieldMeta.name']).toEqual({ state: 'confirmed', source: 'user', note: null, sourceRef: null });
  });

  it('excludes unchanged values', () => {
    const current = normalizeProfile({ basics: { name: 'Apex AI' } });
    const { set, touched } = planPatch({ basics: { name: 'Apex AI' } }, current);
    expect(set).toEqual({});
    expect(touched).toEqual([]);
  });

  it('marks a cleared AI field as missing/user', () => {
    const current = normalizeProfile({ basics: { name: 'Apex AI' } });
    const { set } = planPatch({ basics: { name: null } }, current);
    expect(set['profile.basics.name']).toBeNull();
    expect(set['fieldMeta.name']).toEqual({ state: 'missing', source: 'user', note: null, sourceRef: null });
  });

  it('marks a cleared AI array as missing/user', () => {
    const current = normalizeProfile({ market: { revenueModel: ['SaaS'] } });
    const { set } = planPatch({ market: { revenueModel: [] } }, current);
    expect(set['fieldMeta.revenueModel']).toEqual({
      state: 'missing',
      source: 'user',
      note: null,
      sourceRef: null,
    });
  });

  it('does not write metadata for non-AI fields', () => {
    const current = normalizeProfile({});
    const { set } = planPatch({ problemSolution: { competitiveAdvantage: 'Strong data moat' } }, current);
    expect(set['profile.problemSolution.competitiveAdvantage']).toBe('Strong data moat');
    expect(set['fieldMeta.competitiveAdvantage']).toBeUndefined();
  });

  it('resets domain verification when the website host changes', () => {
    const current = normalizeProfile({
      website: { websiteUrl: 'https://apexai.io', domainVerification: { status: 'verified', host: 'apexai.io' } },
    });
    const { set } = planPatch({ website: { websiteUrl: 'https://newdomain.com' } }, current);
    expect(set['profile.website.domainVerification']).toEqual({
      status: 'unverified',
      host: null,
      recordHost: null,
      recordValue: null,
      checkedAt: null,
      verifiedAt: null,
    });
  });

  it('does not reset domain verification when only the path changes', () => {
    const current = normalizeProfile({
      website: { websiteUrl: 'https://apexai.io', domainVerification: { status: 'verified', host: 'apexai.io' } },
    });
    const { set } = planPatch({ website: { websiteUrl: 'https://apexai.io/pricing' } }, current);
    expect(set['profile.website.websiteUrl']).toBe('https://apexai.io/pricing');
    expect(set['profile.website.domainVerification']).toBeUndefined();
  });
});

describe('sanitizeAiResult', () => {
  it('drops unknown keys', () => {
    const { accepted, rejected } = sanitizeAiResult({
      fields: { evil: { value: 'x' }, name: { value: 'Apex AI' } },
    });
    expect(accepted.name.value).toBe('Apex AI');
    expect(accepted.evil).toBeUndefined();
    expect(rejected).toContainEqual({ key: 'evil', reason: 'unknown_field' });
  });

  it('drops known non-AI fields such as websiteUrl', () => {
    const { accepted, rejected } = sanitizeAiResult({
      fields: { websiteUrl: { value: 'https://apexai.io' } },
    });
    expect(accepted.websiteUrl).toBeUndefined();
    expect(rejected).toContainEqual({ key: 'websiteUrl', reason: 'unknown_field' });
  });

  it('drops invalid enum values', () => {
    const { accepted, rejected } = sanitizeAiResult({
      fields: { stage: { value: 'bogus' } },
    });
    expect(accepted.stage).toBeUndefined();
    expect(rejected).toContainEqual({ key: 'stage', reason: 'invalid_value' });
  });

  it('strips control characters and collapses whitespace in line fields', () => {
    const { accepted } = sanitizeAiResult({
      fields: { name: { value: 'Apex\u0000   AI' } },
    });
    expect(accepted.name.value).toBe('Apex AI');
  });

  it('truncates long text to the registry limit', () => {
    const { accepted } = sanitizeAiResult({
      fields: { problemStatement: { value: 'A'.repeat(1200) } },
    });
    expect(accepted.problemStatement.value).toHaveLength(1000);
  });

  it('preserves and sanitizes a valid review flag', () => {
    const { accepted } = sanitizeAiResult({
      fields: {
        name: {
          value: 'Apex AI',
          flag: { type: 'needs_review', note: '  verify\u0000revenue  ' },
          sourceRef: '  slide 3  ',
        },
      },
    });
    expect(accepted.name.flag).toEqual({ type: 'needs_review', note: 'verify revenue' });
    expect(accepted.name.sourceRef).toBe('slide 3');
  });

  it('ignores null, undefined and empty values', () => {
    const { accepted, rejected } = sanitizeAiResult({
      fields: { name: { value: null }, category: { value: '' }, stage: { value: undefined } },
    });
    expect(accepted).toEqual({});
    expect(rejected).toEqual([]);
  });

  it('never accepts prototype keys', () => {
    const fields = JSON.parse(
      '{"__proto__":{"value":"x"},"constructor":{"value":"y"},"name":{"value":"Apex AI"}}',
    );
    const { accepted, rejected } = sanitizeAiResult({ fields });
    expect(Object.keys(accepted)).toEqual(['name']);
    expect(rejected).toContainEqual({ key: '__proto__', reason: 'unknown_field' });
    expect(rejected).toContainEqual({ key: 'constructor', reason: 'unknown_field' });
  });

  it('does not modify the original input object', () => {
    const input = { fields: { name: { value: 'Apex\u0000AI' } }, meta: { slideCount: 4, parser: ' pdf ' } };
    const snapshot = JSON.stringify(input);
    sanitizeAiResult(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('sanitizes meta values', () => {
    const { meta } = sanitizeAiResult({
      meta: { slideCount: 12, parser: '  pdf  ' },
      fields: {},
    });
    expect(meta).toEqual({ slideCount: 12, parser: 'pdf' });
  });

  it('rejects invalid meta values', () => {
    const { meta } = sanitizeAiResult({ meta: { slideCount: -1, parser: 42 }, fields: {} });
    expect(meta).toEqual({ slideCount: null, parser: null });
  });
});

describe('planApply', () => {
  it('writes AI values and ai_extracted metadata', () => {
    const profile = normalizeProfile({});
    const accepted = { name: { value: 'Apex AI', flag: null, sourceRef: 'slide 1' } };
    const { set, appliedKeys } = planApply(profile, {}, accepted);
    expect(set['profile.basics.name']).toBe('Apex AI');
    expect(set['fieldMeta.name']).toEqual({
      state: 'ai_extracted',
      source: 'ai',
      note: null,
      sourceRef: 'slide 1',
    });
    expect(appliedKeys).toContain('name');
  });

  it('writes needs_review metadata when a flag is present', () => {
    const profile = normalizeProfile({});
    const accepted = { name: { value: 'Apex AI', flag: { type: 'needs_review', note: 'check' }, sourceRef: null } };
    const { set } = planApply(profile, {}, accepted);
    expect(set['fieldMeta.name'].state).toBe('needs_review');
    expect(set['fieldMeta.name'].note).toBe('check');
  });

  it('never overwrites a user-owned field', () => {
    const profile = normalizeProfile({ basics: { name: 'User Name' } });
    const meta = { name: { state: 'confirmed', source: 'user' } };
    const accepted = { name: { value: 'AI Name', flag: null, sourceRef: null } };
    const { set, appliedKeys } = planApply(profile, meta, accepted);
    expect(set['profile.basics.name']).toBeUndefined();
    expect(appliedKeys).not.toContain('name');
  });

  it('marks empty AI fields as missing/ai', () => {
    const profile = normalizeProfile({});
    const { set, missingKeys } = planApply(profile, {}, {});
    expect(set['fieldMeta.category']).toEqual({
      state: 'missing',
      source: 'ai',
      note: null,
      sourceRef: null,
    });
    expect(missingKeys).toContain('category');
  });

  it('never marks seekingInvestment missing', () => {
    const profile = normalizeProfile({});
    const { set, missingKeys } = planApply(profile, {}, {});
    expect(set['fieldMeta.seekingInvestment']).toBeUndefined();
    expect(missingKeys).not.toContain('seekingInvestment');
  });

  it('does not mark an already-filled field missing', () => {
    const profile = normalizeProfile({ basics: { category: 'AI' } });
    const { set, missingKeys } = planApply(profile, {}, {});
    expect(set['fieldMeta.category']).toBeUndefined();
    expect(missingKeys).not.toContain('category');
  });
});

describe('reviewCounts', () => {
  it('computes all counters', () => {
    const counts = reviewCounts({
      name: { source: 'ai', state: 'ai_extracted' },
      category: { source: 'ai', state: 'needs_review' },
      stage: { source: 'ai', state: 'missing' },
      targetMarket: { source: 'user', state: 'confirmed' },
    });
    expect(counts).toEqual({
      aiExtractedCount: 2,
      needsReviewCount: 1,
      missingCount: 1,
    });
  });

  it('defaults to zeros', () => {
    expect(reviewCounts()).toEqual({ aiExtractedCount: 0, needsReviewCount: 0, missingCount: 0 });
  });
});

describe('computeCompletion', () => {
  it('returns a small finite percentage for an empty profile', () => {
    const result = computeCompletion({ profile: normalizeProfile({}), hasLogo: false, hasDeck: false });
    expect(Number.isNaN(result.percent)).toBe(false);
    expect(Number.isFinite(result.percent)).toBe(true);
    expect(result.percent).toBeGreaterThanOrEqual(0);
    expect(result.percent).toBeLessThanOrEqual(100);
    expect(result.percent).toBe(0);
    expect(result.missing).toHaveLength(25);
    expect(result.missing).toContain('logo');
    expect(result.missing).toContain('deck');
    expect(result.missing).toContain('links');
  });

  it('increases when fields are populated', () => {
    const empty = computeCompletion({ profile: normalizeProfile({}), hasLogo: false, hasDeck: false });
    const filled = computeCompletion({
      profile: normalizeProfile({
        basics: { name: 'Apex AI', oneLineDescription: 'AI for logistics', category: 'AI', stage: 'idea' },
      }),
      hasLogo: true,
      hasDeck: true,
    });
    expect(filled.percent).toBeGreaterThan(empty.percent);
  });

  it('reaches 100 when every applicable item is filled', () => {
    const profile = normalizeProfile({
      basics: {
        name: 'Apex AI',
        oneLineDescription: 'AI for logistics',
        category: 'AI',
        targetMarket: 'Logistics',
        stage: 'launched',
      },
      problemSolution: {
        problemStatement: 'Logistics teams lack visibility in real time.',
        proposedSolution: 'AI platform that predicts delays before they happen.',
        uvp: 'Predictive',
        competitiveAdvantage: 'Data moat',
      },
      market: {
        targetAudience: 'Logistics managers',
        targetGeography: 'MENA',
        revenueModel: ['SaaS'],
        tam: { amountUsd: 1000, description: null },
        sam: { amountUsd: 500, description: null },
        som: { amountUsd: 100, description: null },
        icp: { description: 'Mid-market logistics', tags: ['B2B'], timeToValueDays: 30 },
      },
      businessModel: { summary: 'Subscription', avgContractValueUsd: 5000 },
      company: { location: 'Dubai', foundedYear: 2024, employeesRange: '1-10' },
      leadership: { members: [{ name: 'A Founder', title: 'CEO', background: null }] },
      links: { linkedinUrl: 'https://apexai.io/company' },
      website: { websiteUrl: 'https://apexai.io' },
      traction: {
        mrrUsd: 1000,
        monthlyActiveUsers: 50,
        mrrHistory: [{ month: '2025-01', mrrUsd: 1000 }],
      },
    });
    const result = computeCompletion({ profile, hasLogo: true, hasDeck: true });
    expect(result.percent).toBe(100);
    expect(result.missing).toEqual([]);
  });

  it('adds conditional items for a launched startup', () => {
    const result = computeCompletion({ profile: normalizeProfile({ basics: { stage: 'launched' } }), hasLogo: false, hasDeck: false });
    expect(result.missing).toContain('websiteUrl');
    expect(result.missing).toContain('mrrUsd');
    expect(result.missing).toContain('monthlyActiveUsers');
    expect(result.missing).toContain('mrrHistory');
    // 25 base items minus the filled `stage` item, plus websiteUrl and three traction items.
    expect(result.missing).toHaveLength(28);
  });

  it('adds conditional funding items when seeking investment', () => {
    const result = computeCompletion({
      profile: normalizeProfile({ funding: { seekingInvestment: true } }),
      hasLogo: false,
      hasDeck: false,
    });
    expect(result.missing).toContain('amountRequestedUsd');
    expect(result.missing).toContain('equityOfferedPercent');
    expect(result.missing).toContain('roundType');
    expect(result.missing).toContain('useOfFundsAllocation');
    expect(result.missing).toHaveLength(29);
  });

  it('omits conditional items when conditions do not apply', () => {
    const result = computeCompletion({ profile: normalizeProfile({}), hasLogo: false, hasDeck: false });
    expect(result.missing).not.toContain('websiteUrl');
    expect(result.missing).not.toContain('mrrUsd');
    expect(result.missing).not.toContain('amountRequestedUsd');
  });
});
