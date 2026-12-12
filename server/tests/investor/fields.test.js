import { describe, expect, it } from 'vitest';
import { COUNTRY_CODES, countryName, isCountryCode } from '../../src/investor/countries.js';
import {
  FIELD_INDEX,
  GROUPS,
  computeReadiness,
  crossIssues,
  isOrgType,
  issuesBeforeStep,
  normalizeProfile,
  patchSchema,
  planPatch,
  requiredIssues,
  sweetSpotUsd,
} from '../../src/investor/fields.js';

describe('investor fields registry', () => {
  it('FIELD_INDEX has exactly 24 ids', () => {
    expect(Object.keys(FIELD_INDEX)).toHaveLength(24);
  });

  it('COUNTRY_CODES has exactly 250 entries (249 ISO + EU)', () => {
    expect(COUNTRY_CODES.size).toBe(250);
    expect(COUNTRY_CODES.has('EU')).toBe(true);
  });

  it('normalizeProfile({}) returns all 7 groups with defaults', () => {
    const p = normalizeProfile({});
    expect(Object.keys(p).sort()).toEqual(
      ['geographic', 'identity', 'links', 'organization', 'preferences', 'ticket', 'track'].sort()
    );
    expect(p.ticket.currency).toBe('USD');
    expect(p.preferences.stages).toEqual([]);
    expect(p.preferences.sectors).toEqual([]);
    expect(p.preferences.customSectors).toEqual([]);
    expect(p.preferences.keywords).toEqual([]);
    expect(p.geographic.countries).toEqual([]);
    expect(p.ticket.followOnInvestments).toBe(false);
    expect(p.track.noPreviousInvestments).toBe(false);
    expect(p.identity.classification).toBeNull();
    expect(p.identity.location).toBeNull();
    expect(p.ticket.minCheckUsd).toBeNull();
    expect(p.ticket.maxCheckUsd).toBeNull();
    expect(p.geographic.scope).toBeNull();
  });

  it('patchSchema accepts a valid partial body', () => {
    const res = patchSchema.safeParse({
      identity: { classification: 'angel', location: 'Cairo' },
    });
    expect(res.success).toBe(true);
  });

  it('patchSchema rejects invalid shapes/values', () => {
    expect(patchSchema.safeParse({ unknown: {} }).success).toBe(false);
    expect(patchSchema.safeParse({ identity: { nope: 'x' } }).success).toBe(false);
    expect(patchSchema.safeParse({}).success).toBe(false);
    expect(patchSchema.safeParse({ identity: {} }).success).toBe(false);
    expect(patchSchema.safeParse({ identity: { classification: 'Angel' } }).success).toBe(false);
    expect(patchSchema.safeParse({ track: { noPreviousInvestments: null } }).success).toBe(false);
    expect(patchSchema.safeParse({ preferences: { stages: null } }).success).toBe(false);
  });

  it('enforces lengths', () => {
    expect(patchSchema.safeParse({ identity: { bio: 'a'.repeat(500) } }).success).toBe(true);
    expect(patchSchema.safeParse({ identity: { bio: 'a'.repeat(501) } }).success).toBe(false);
    expect(patchSchema.safeParse({ identity: { location: 'a'.repeat(100) } }).success).toBe(true);
    expect(patchSchema.safeParse({ identity: { location: 'a'.repeat(101) } }).success).toBe(false);
    expect(patchSchema.safeParse({ identity: { location: 'a' } }).success).toBe(false);
  });

  it('rejects control chars in single-line fields but allows newline in bio', () => {
    expect(patchSchema.safeParse({ identity: { location: 'Cairo\u0000' } }).success).toBe(false);
    expect(patchSchema.safeParse({ identity: { bio: 'line1\nline2' } }).success).toBe(true);
  });

  it('validates ticket fields', () => {
    expect(patchSchema.safeParse({ ticket: { minCheckUsd: 25000, maxCheckUsd: 100000 } }).success).toBe(true);
    expect(patchSchema.safeParse({ ticket: { minCheckUsd: 0 } }).success).toBe(false);
    expect(patchSchema.safeParse({ ticket: { minCheckUsd: 1.5 } }).success).toBe(false);
    expect(patchSchema.safeParse({ ticket: { minCheckUsd: '100' } }).success).toBe(false);
    expect(patchSchema.safeParse({ ticket: { currency: 'EUR' } }).success).toBe(false);
    expect(patchSchema.safeParse({ ticket: { annualDeploymentTarget: '3-5' } }).success).toBe(true);
    expect(patchSchema.safeParse({ ticket: { annualDeploymentTarget: '1-2' } }).success).toBe(false);
    expect(patchSchema.safeParse({ ticket: { annualDeploymentTarget: '3 to 5' } }).success).toBe(false);
  });

  it('validates preferences', () => {
    expect(patchSchema.safeParse({ preferences: { stages: ['idea', 'idea'] } }).success).toBe(false);
    expect(patchSchema.safeParse({ preferences: { stages: ['launched'] } }).success).toBe(false);
    expect(patchSchema.safeParse({ preferences: { sectors: ['AI'] } }).success).toBe(false);
    expect(patchSchema.safeParse({ preferences: { customSectors: ['fintech'] } }).success).toBe(false);
    expect(patchSchema.safeParse({ preferences: { customSectors: ['FinTech'] } }).success).toBe(false);
    expect(patchSchema.safeParse({ preferences: { customSectors: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'] } }).success).toBe(false);
    expect(patchSchema.safeParse({ preferences: { keywords: ['k1','k2','k3','k4','k5','k6','k7','k8','k9','k10','k11'] } }).success).toBe(false);
    expect(patchSchema.safeParse({ preferences: { keywords: ['x'] } }).success).toBe(false);
    for (const bad of ['ecommerce', 'ai_ml', 'E commerce', 'fin-tech']) {
      expect(patchSchema.safeParse({ preferences: { customSectors: [bad] } }).success).toBe(false);
    }
  });

  it('validates geographic fields', () => {
    expect(patchSchema.safeParse({ geographic: { countries: ['US', 'CA', 'GB', 'EU'] } }).success).toBe(true);
    expect(patchSchema.safeParse({ geographic: { countries: ['XX'] } }).success).toBe(false);
    expect(patchSchema.safeParse({ geographic: { countries: ['us'] } }).success).toBe(false);
    expect(patchSchema.safeParse({ geographic: { countries: ['US', 'US'] } }).success).toBe(false);
    const thirtyOne = ["AD","AE","AF","AG","AI","AL","AM","AO","AQ","AR","AS","AT","AU","AW","AX","AZ","BA","BB","BD","BE","BF","BG","BH","BI","BJ","BL","BM","BN","BO","BQ","BR"];
    expect(patchSchema.safeParse({ geographic: { countries: thirtyOne } }).success).toBe(false);
    expect(patchSchema.safeParse({ geographic: { scope: 'world' } }).success).toBe(false);
  });

  it('validates links', () => {
    expect(patchSchema.safeParse({ links: { personalWebsiteUrl: 'javascript:alert(1)' } }).success).toBe(false);
    expect(patchSchema.safeParse({ links: { personalWebsiteUrl: 'ftp://example.com' } }).success).toBe(false);
    expect(patchSchema.safeParse({ links: { personalWebsiteUrl: 'example.com' } }).success).toBe(false);
    expect(patchSchema.safeParse({ links: { personalWebsiteUrl: 'http://localhost' } }).success).toBe(false);
    expect(patchSchema.safeParse({ links: { personalWebsiteUrl: 'https://exa mple.com' } }).success).toBe(false);
    expect(patchSchema.safeParse({ links: { personalWebsiteUrl: 'https://example.com/\nfoo' } }).success).toBe(false);
    expect(patchSchema.safeParse({ links: { personalWebsiteUrl: 'https://example.com/\tfoo' } }).success).toBe(false);

    expect(patchSchema.safeParse({ links: { linkedinUrl: 'https://evil.com/in/x' } }).success).toBe(false);
    expect(patchSchema.safeParse({ links: { linkedinUrl: 'https://notlinkedin.com/in/x' } }).success).toBe(false);
    expect(patchSchema.safeParse({ links: { linkedinUrl: 'https://linkedin.com.evil.io/in/x' } }).success).toBe(false);
    expect(patchSchema.safeParse({ links: { linkedinUrl: 'https://www.linkedin.com/in/x' } }).success).toBe(true);

    expect(patchSchema.safeParse({ links: { xUrl: 'https://x.com/someone' } }).success).toBe(true);
    expect(patchSchema.safeParse({ links: { xUrl: 'https://twitter.com/someone' } }).success).toBe(true);
    expect(patchSchema.safeParse({ links: { xUrl: 'https://example.com/someone' } }).success).toBe(false);

    expect(patchSchema.safeParse({ links: { personalWebsiteUrl: 'https://example.com' } }).success).toBe(true);
  });
});

describe('investor field rules', () => {
  it('requiredIssues(empty profile) returns the exact ordered base issues', () => {
    const issues = requiredIssues(normalizeProfile({}));
    expect(issues.map((i) => i.key)).toEqual([
      'identity.classification',
      'identity.location',
      'ticket.minCheckUsd',
      'ticket.maxCheckUsd',
      'geographic.scope',
      'preferences.stages',
      'preferences.sectors',
    ]);
  });

  it('regional scope without countries requires countries; global does not', () => {
    const base = normalizeProfile({ geographic: { scope: 'regional' } });
    expect(requiredIssues(base).some((i) => i.key === 'geographic.countries')).toBe(true);
    const global = normalizeProfile({ geographic: { scope: 'global' } });
    expect(requiredIssues(global).some((i) => i.key === 'geographic.countries')).toBe(false);
  });

  it('vc_firm adds org/link required fields; investment_professional and angel do not', () => {
    const vc = normalizeProfile({ identity: { classification: 'vc_firm' } });
    const keys = requiredIssues(vc).map((i) => i.key);
    expect(keys).toContain('organization.firmName');
    expect(keys).toContain('organization.representativeTitle');
    expect(keys).toContain('links.companyWebsiteUrl');

    for (const cls of ['investment_professional', 'angel']) {
      const p = normalizeProfile({ identity: { classification: cls } });
      const k = requiredIssues(p).map((i) => i.key);
      expect(k).not.toContain('organization.firmName');
      expect(k).not.toContain('organization.representativeTitle');
      expect(k).not.toContain('links.companyWebsiteUrl');
    }
  });

  it('issuesBeforeStep gates forward movement by earlier-step required fields', () => {
    const empty = normalizeProfile({});
    const toTicket = issuesBeforeStep(empty, 'ticket').map((i) => i.key);
    expect(toTicket).toEqual(['identity.classification', 'identity.location']);

    const complete = normalizeProfile({
      identity: { classification: 'angel', location: 'Cairo' },
      ticket: { minCheckUsd: 1000, maxCheckUsd: 2000 },
      preferences: { stages: ['seed'], sectors: ['fintech'] },
      geographic: { scope: 'global', countries: [] },
      links: {},
      track: { noPreviousInvestments: true },
    });
    expect(issuesBeforeStep(complete, 'investments')).toEqual([]);

    const vc = normalizeProfile({
      identity: { classification: 'vc_firm', location: 'Cairo' },
      ticket: { minCheckUsd: 1000, maxCheckUsd: 2000 },
      preferences: { stages: ['seed'], sectors: ['fintech'] },
      geographic: { scope: 'global', countries: [] },
      organization: { firmName: 'Acme', representativeTitle: 'Partner' },
      links: { companyWebsiteUrl: null },
    });
    expect(issuesBeforeStep(vc, 'review').map((i) => i.key)).toContain('links.companyWebsiteUrl');
  });

  it('crossIssues enforces min<=max and noPreviousInvestments conflict', () => {
    expect(crossIssues(normalizeProfile({ ticket: { minCheckUsd: 5, maxCheckUsd: 2 } }))).toEqual([
      { key: 'ticket.maxCheckUsd', message: 'Maximum must be greater than or equal to the minimum' },
    ]);
    expect(crossIssues(normalizeProfile({ ticket: { minCheckUsd: 5, maxCheckUsd: 5 } }))).toEqual([]);
    expect(
      crossIssues(normalizeProfile({ track: { noPreviousInvestments: true } }), 1)
    ).toEqual([{ key: 'track.noPreviousInvestments', message: 'Remove your investments first' }]);
  });

  it('sweetSpotUsd clamps benchmark into range and returns null when missing/invalid', () => {
    expect(sweetSpotUsd(normalizeProfile({ ticket: { minCheckUsd: 25000, maxCheckUsd: 100000 } }))).toBe(50000);
    expect(sweetSpotUsd(normalizeProfile({ ticket: { minCheckUsd: 60000, maxCheckUsd: 100000 } }))).toBe(60000);
    expect(sweetSpotUsd(normalizeProfile({ ticket: { minCheckUsd: 1000, maxCheckUsd: 20000 } }))).toBe(20000);
    expect(sweetSpotUsd(normalizeProfile({ ticket: { minCheckUsd: null, maxCheckUsd: 100000 } }))).toBeNull();
  });

  it('planPatch returns only changed dotted fields and ignores unchanged values', () => {
    const current = normalizeProfile({ identity: { location: 'Cairo' } });
    const { set, touched } = planPatch(
      { identity: { location: 'Alexandria', classification: null } },
      current
    );
    expect(set).toEqual({ 'profile.identity.location': 'Alexandria' });
    expect(touched).toEqual(['identity.location']);
  });

  it('computeReadiness never NaN, grows, and includes org-only items only for org types', () => {
    const empty = computeReadiness({ profile: normalizeProfile({}), investmentsCount: 0 });
    expect(Number.isNaN(empty.percent)).toBe(false);
    expect(empty.percent).toBeGreaterThanOrEqual(0);

    const fuller = computeReadiness({
      profile: normalizeProfile({
        identity: { classification: 'angel', location: 'Cairo', professionalTitle: 'Angel', bio: 'Hi' },
        ticket: { minCheckUsd: 1, maxCheckUsd: 2 },
        preferences: { stages: ['seed'], sectors: ['fintech'], keywords: ['saas'] },
        geographic: { scope: 'global' },
        links: { linkedinUrl: 'https://www.linkedin.com/in/x' },
        track: { noPreviousInvestments: true },
      }),
      investmentsCount: 0,
    });
    expect(fuller.percent).toBeGreaterThan(empty.percent);

    const angel = computeReadiness({ profile: normalizeProfile({ identity: { classification: 'angel' } }), investmentsCount: 0 });
    const vc = computeReadiness({ profile: normalizeProfile({ identity: { classification: 'vc_firm' } }), investmentsCount: 0 });
    expect(angel.missing).not.toContain('firmName');
    expect(vc.missing).toContain('firmName');
  });
});

describe('investor fields/countries extra coverage (Phase 1 spec)', () => {
  it('GROUPS has exactly 7 groups in expected order', () => {
    expect(GROUPS).toEqual(['identity', 'organization', 'ticket', 'preferences', 'geographic', 'links', 'track']);
  });

  it('normalizeProfile ignores unknown keys and keeps provided values', () => {
    const p = normalizeProfile({ identity: { location: 'Cairo', nope: 'x' }, nopeGroup: { x: 1 } });
    expect(p.identity.location).toBe('Cairo');
    expect(p.identity.classification).toBeNull();
    expect(p.nopeGroup).toBeUndefined();
    expect(p.identity.nope).toBeUndefined();
  });

  it('patchSchema accepts null for nullable fields and rejects overlong URL', () => {
    expect(patchSchema.safeParse({ identity: { bio: null } }).success).toBe(true);
    const longUrl = 'https://example.com/' + 'a'.repeat(290);
    expect(patchSchema.safeParse({ links: { personalWebsiteUrl: longUrl } }).success).toBe(false);
  });

  it('isOrgType is true only for vc_firm and other_organization', () => {
    expect(isOrgType(normalizeProfile({ identity: { classification: 'vc_firm' } }))).toBe(true);
    expect(isOrgType(normalizeProfile({ identity: { classification: 'other_organization' } }))).toBe(true);
    for (const cls of ['angel', 'individual', 'investment_professional', null]) {
      expect(isOrgType(normalizeProfile({ identity: { classification: cls } }))).toBe(false);
    }
  });

  it('country helpers behave as expected', () => {
    expect(isCountryCode('US')).toBe(true);
    expect(isCountryCode('EU')).toBe(true);
    expect(isCountryCode('us')).toBe(false);
    expect(isCountryCode('XX')).toBe(false);
    expect(isCountryCode(123)).toBe(false);
    expect(countryName('US')).toBe('United States');
    expect(typeof countryName('EU')).toBe('string');
    expect(countryName('EU').length).toBeGreaterThan(0);
  });
});
