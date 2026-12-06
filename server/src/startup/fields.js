import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import * as C from './constants.js';

/* ---------- primitive builders ---------- */
const CTRL_LINE = /[\u0000-\u001F\u007F]/;                         // any control char (single-line fields)
const CTRL_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/; // multi-line: allows \t \n \r

export function isSafeHttpUrl(v) {
  try {
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol)) return false;
    if (u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    if (!h.includes('.') || h.endsWith('.') || h === 'localhost') return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.startsWith('[')) return false;
    return /^[a-z0-9.-]+$/.test(h);
  } catch {
    return false;
  }
}

const L = (min, max) => ({
  kind: 'line', maxLen: max,
  schema: z.string().trim().min(min).max(max).refine((v) => !CTRL_LINE.test(v), 'Invalid characters'),
});
const T = (min, max) => ({
  kind: 'text', maxLen: max,
  schema: z.string().trim().min(min).max(max).refine((v) => !CTRL_TEXT.test(v), 'Invalid characters'),
});
const URLF = () => ({
  kind: 'url', maxLen: 300,
  schema: z.string().trim().max(300).refine(isSafeHttpUrl, 'Enter a valid http(s) URL'),
});
const usd = z.number().int().min(0).max(1e12);
const pct = z.number().min(0).max(100);
const line = (min, max) => L(min, max).schema;
const text = (min, max) => T(min, max).schema;
const unique = (a) => new Set(a).size === a.length;

/* def(): { schema, nullable, ai, required, requiredWhen, activeWhen, step, default } */
function def(base, opts = {}) {
  const d = { nullable: true, ai: false, required: false, step: 'complete', default: null, ...base, ...opts };
  return d;
}
const arr = (schema, max, extra) => {
  let s = z.array(schema).max(max);
  if (extra) s = s.refine(extra.fn, extra.msg);
  return { schema: s, nullable: false, default: [] };
};
const bool = () => ({ schema: z.boolean(), nullable: false, default: false });

/* ---------- THE FIELD REGISTRY (single source of truth) ---------- */
export const FIELDS = {
  basics: {
    name:               def(L(2, 80),   { ai: true, required: true, step: 'review' }),
    oneLineDescription: def(L(1, 200),  { ai: true, required: true, step: 'review' }),
    category:           def(L(2, 80),   { ai: true, required: true, step: 'review' }),
    targetMarket:       def(L(2, 120),  { ai: true, step: 'review' }),
    stage:              def({ schema: z.enum(C.STAGES) }, { ai: true, required: true, step: 'review' }),
  },
  problemSolution: {
    problemStatement:    def(T(10, 1000), { ai: true, required: true, step: 'review' }),
    proposedSolution:    def(T(10, 1000), { ai: true, required: true, step: 'review' }),
    uvp:                 def(T(1, 300),   { ai: true, step: 'review' }),
    competitiveAdvantage: def(T(1, 400)),
  },
  market: {
    targetAudience:    def(L(2, 200), { ai: true, required: true, step: 'review' }),
    targetGeography:   def(L(2, 120), { ai: true, step: 'review' }),
    marketSizeSummary: def(L(1, 200), { ai: true, step: 'review' }),
    revenueModel:      def(arr(line(2, 40), 10), { ai: true, step: 'review' }),
    tam: def({ schema: z.object({ amountUsd: usd.nullable(), description: line(1, 160).nullable() }).strict()
      .refine((v) => v.amountUsd !== null || v.description !== null, 'Provide an amount or a description') }, { ai: true }),
    sam: def({ schema: z.object({ amountUsd: usd.nullable(), description: line(1, 160).nullable() }).strict()
      .refine((v) => v.amountUsd !== null || v.description !== null, 'Provide an amount or a description') }, { ai: true }),
    som: def({ schema: z.object({ amountUsd: usd.nullable(), description: line(1, 160).nullable() }).strict()
      .refine((v) => v.amountUsd !== null || v.description !== null, 'Provide an amount or a description') }, { ai: true }),
    marketSource: def(L(1, 80)),
    icp: def({ schema: z.object({
      description: text(1, 300).nullable(),
      tags: z.array(line(2, 40)).max(6),
      timeToValueDays: z.number().int().min(0).max(3650).nullable(),
    }).strict() }),
  },
  businessModel: {
    pricingModels: def(arr(z.object({ name: line(1, 60), description: text(1, 240) }).strict(), 4)),
    summary:       def(T(1, 600)),
    avgContractValueUsd: def({ schema: usd }),
    grossMarginPercent:  def({ schema: pct }),
    cacPaybackMonths:    def({ schema: z.number().min(0).max(120) }),
    ltvCacRatio:         def({ schema: z.number().min(0).max(1000) }),
    contractTerms:       def(L(1, 80)),
  },
  traction: {
    totalRegisteredUsers: def({ schema: z.number().int().min(0).max(1e10) }, { ai: true, step: 'review', activeWhen: 'launched' }),
    monthlyActiveUsers:   def({ schema: z.number().int().min(0).max(1e10) }, { ai: true, step: 'review', activeWhen: 'launched' }),
    mrrUsd:               def({ schema: usd }, { ai: true, step: 'review', activeWhen: 'launched' }),
    momGrowthPercent:     def({ schema: z.number().min(-100).max(10000) }, { ai: true, step: 'review', activeWhen: 'launched' }),
    enterprisePilots:     def({ schema: z.number().int().min(0).max(100000) }, { activeWhen: 'launched' }),
    pilotsNote:           def(L(1, 60), { activeWhen: 'launched' }),
    netRetentionPercent:  def({ schema: z.number().min(0).max(1000) }, { activeWhen: 'launched' }),
    retentionNote:        def(L(1, 60), { activeWhen: 'launched' }),
    mrrHistory: def(arr(
      z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), mrrUsd: usd }).strict(), 12,
      { fn: (a) => unique(a.map((x) => x.month)), msg: 'Months must be unique' },
    ), { activeWhen: 'launched' }),
  },
  funding: {
    seekingInvestment:   def(bool(), { ai: true, step: 'review' }),
    amountRequestedUsd:  def({ schema: usd.min(1) }, { ai: true, step: 'review', requiredWhen: 'seekingInvestment' }),
    equityOfferedPercent: def({ schema: z.number().gt(0).max(100) }, { ai: true, step: 'review', requiredWhen: 'seekingInvestment' }),
    useOfFunds:          def(T(1, 300), { ai: true, step: 'review' }),
    roundType:           def({ schema: z.enum(C.ROUND_TYPES) }),
    instrument:          def({ schema: z.enum(C.INSTRUMENTS) }),
    valuationCapUsd:     def({ schema: usd.min(1) }),
    minimumCheckUsd:     def({ schema: usd.min(1) }),
    closingDate:         def({ schema: z.iso.date() }),
    committedUsd:        def({ schema: usd }),
    backers:             def(L(1, 160)),
    previousFunding:     def({ schema: z.object({ amountUsd: usd, roundLabel: line(1, 40).nullable(), investorsNote: line(1, 80).nullable() }).strict() }),
    useOfFundsAllocation: def(arr(
      z.object({ label: line(1, 60), percent: pct }).strict(), 6,
      { fn: (a) => a.length === 0 || Math.abs(a.reduce((s, x) => s + x.percent, 0) - 100) < 0.01, msg: 'Percentages must add up to 100' },
    )),
    runwayMonths:        def({ schema: z.number().int().min(1).max(120) }),
  },
  techTeam: {
    seekingTechTeam:   def(bool(), { step: 'review' }),
    rolesNeeded:       def(arr(line(2, 60), 15), { step: 'review' }),
    collaborationTypes: def(arr(z.enum(C.COLLAB_TYPES), 3, { fn: unique, msg: 'Duplicate values' }), { step: 'review', requiredWhen: 'seekingTechTeam' }),
    compensationType:  def({ schema: z.enum(C.COMPENSATION_TYPES) }, { step: 'review', requiredWhen: 'seekingTechTeam' }),
  },
  website: {
    websiteUrl:     def(URLF(), { step: 'review', activeWhen: 'launched' }),
    productDemoUrl: def(URLF(), { step: 'review', activeWhen: 'launched' }),
  },
  links: {
    linkedinUrl: def(URLF(), { step: 'review' }),
    xUrl:        def(URLF(), { step: 'review' }),
    githubUrl:   def(URLF(), { step: 'review' }),
  },
  company: {
    location:        def(L(2, 100)),
    foundedYear:     def({ schema: z.number().int().min(1900).max(2100) }),
    foundedQuarter:  def({ schema: z.number().int().min(1).max(4) }),
    employeesRange:  def({ schema: z.enum(C.EMPLOYEE_RANGES) }),
    legalEntityType: def(L(1, 60)),
    certifications:  def(arr(line(2, 40), 10)),
    founderTitle:    def(L(2, 60)),
  },
  leadership: {
    members: def(arr(z.object({ name: line(2, 80), title: line(2, 80), background: line(1, 160).nullable() }).strict(), 6)),
  },
};

/* ---------- derived indexes ---------- */
export const GROUPS = Object.keys(FIELDS);
export const FIELD_INDEX = {};   // key -> { group, ...def }
for (const g of GROUPS) for (const [k, d] of Object.entries(FIELDS[g])) {
  if (FIELD_INDEX[k]) throw new Error(`Duplicate field key: ${k}`);
  FIELD_INDEX[k] = { group: g, key: k, ...d };
}
export const AI_FIELD_KEYS = Object.keys(FIELD_INDEX).filter((k) => FIELD_INDEX[k].ai);

export const valueSchema = (d) => (d.nullable ? d.schema.nullable() : d.schema);

export function profileDefaults() {
  const p = {};
  for (const g of GROUPS) {
    p[g] = {};
    for (const [k, d] of Object.entries(FIELDS[g])) p[g][k] = structuredClone(d.default);
  }
  p.website.domainVerification = emptyVerification();
  return p;
}
export const emptyVerification = () => ({ status: 'unverified', host: null, recordHost: null, recordValue: null, checkedAt: null, verifiedAt: null });

/** Fill every missing key with its default so the API always returns the full shape. */
export function normalizeProfile(raw = {}) {
  const base = profileDefaults();
  for (const g of GROUPS) for (const k of Object.keys(FIELDS[g])) {
    const v = raw?.[g]?.[k];
    if (v !== undefined) base[g][k] = v;
  }
  if (raw?.website?.domainVerification) base.website.domainVerification = { ...emptyVerification(), ...raw.website.domainVerification };
  return base;
}

/* ---------- PATCH body schema ---------- */
const groupSchemas = {};
for (const g of GROUPS) {
  const shape = {};
  for (const [k, d] of Object.entries(FIELDS[g])) shape[k] = valueSchema(d).optional();
  groupSchemas[g] = z.object(shape).strict().optional();
}
export const patchSchema = z.object(groupSchemas).strict().refine(
  (b) => Object.values(b).some((g) => g && Object.keys(g).length > 0),
  'Send at least one field',
);

/* ---------- helpers ---------- */
export function isFilled(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.values(v).some((x) => isFilled(x));
  return true;                       // numbers (including 0) and booleans
}

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return null; }
}

/** Fields that must be present before leaving Review / publishing. Returns [{ key, group }]. */
export function missingRequired(profile) {
  const out = [];
  for (const [key, d] of Object.entries(FIELD_INDEX)) {
    let needed = d.required === true;
    if (d.requiredWhen) needed = profile[d.group]?.[d.requiredWhen] === true || profile.funding?.[d.requiredWhen] === true || profile.techTeam?.[d.requiredWhen] === true;
    if (!needed) continue;
    if (!isFilled(profile[d.group]?.[key])) out.push({ key, group: d.group });
  }
  return out;
}

/** Cross-field rules. Returns [{ key, message }]. */
export function crossFieldIssues(profile) {
  const out = [];
  const f = profile.funding || {};
  if (f.committedUsd != null && f.amountRequestedUsd != null && f.committedUsd > f.amountRequestedUsd) {
    out.push({ key: 'funding.committedUsd', message: 'Committed amount cannot exceed the amount requested' });
  }
  return out;
}

/* ---------- completion % ---------- */
const COMPLETION_KEYS = [
  'name', 'oneLineDescription', 'category', 'stage', 'targetMarket', 'problemStatement', 'proposedSolution', 'uvp',
  'competitiveAdvantage', 'targetAudience', 'targetGeography', 'revenueModel', 'tam', 'sam', 'som', 'icp',
  'summary', 'avgContractValueUsd', 'location', 'foundedYear', 'employeesRange', 'members',
];
export function computeCompletion({ profile, hasLogo, hasDeck }) {
  const items = [];
  const add = (id, filled) => items.push({ id, filled: Boolean(filled) });
  add('logo', hasLogo); add('deck', hasDeck);
  for (const k of COMPLETION_KEYS) add(k, isFilled(profile[FIELD_INDEX[k].group][k]));
  add('links', isFilled(profile.links.linkedinUrl) || isFilled(profile.links.xUrl) || isFilled(profile.links.githubUrl));
  const launched = profile.basics.stage === 'launched';
  if (launched) add('websiteUrl', isFilled(profile.website.websiteUrl));
  if (profile.funding.seekingInvestment) for (const k of ['amountRequestedUsd', 'equityOfferedPercent', 'roundType', 'useOfFundsAllocation']) add(k, isFilled(profile.funding[k]));
  if (launched) for (const k of ['mrrUsd', 'monthlyActiveUsers', 'mrrHistory']) add(k, isFilled(profile.traction[k]));
  const filled = items.filter((i) => i.filled).length;
  return { percent: Math.round((filled / items.length) * 100), missing: items.filter((i) => !i.filled).map((i) => i.id) };
}

/* ---------- PATCH planning (pure) ---------- */
const META_USER = { state: 'confirmed', source: 'user', note: null, sourceRef: null };
const META_USER_MISSING = { state: 'missing', source: 'user', note: null, sourceRef: null };

/** body is already validated by patchSchema. Returns Mongo $set operations (dotted paths). */
export function planPatch(body, currentProfile) {
  const set = {};
  const touched = [];
  for (const [group, fields] of Object.entries(body)) {
    for (const [key, value] of Object.entries(fields || {})) {
      if (value === undefined) continue;
      if (isDeepStrictEqual(value, currentProfile[group]?.[key])) continue;   // unchanged -> not a user edit
      set[`profile.${group}.${key}`] = value;
      touched.push(key);
      const d = FIELD_INDEX[key];
      if (d.ai) set[`fieldMeta.${key}`] = value === null || (Array.isArray(value) && value.length === 0) ? META_USER_MISSING : META_USER;
    }
  }
  if (body.website && 'websiteUrl' in body.website && 'profile.website.websiteUrl' in set) {
    if (hostOf(body.website.websiteUrl) !== hostOf(currentProfile.website?.websiteUrl)) set['profile.website.domainVerification'] = emptyVerification();
  }
  return { set, touched };
}

/* ---------- AI result sanitising + apply planning (pure) ---------- */
function truncate(def, v) {
  if (typeof v !== 'string' || !def.maxLen) return v;
  const cleaned = def.kind === 'text' ? v.replace(CTRL_TEXT, '') : v.replace(CTRL_LINE, ' ').replace(/\s+/g, ' ');
  return cleaned.trim().slice(0, def.maxLen).trim();
}
const clip = (v, n) => (typeof v === 'string' ? v.replace(CTRL_LINE, ' ').trim().slice(0, n) : null) || null;

export function sanitizeAiResult(raw) {
  const accepted = {};
  const rejected = [];
  const fields = raw && typeof raw.fields === 'object' && raw.fields !== null && !Array.isArray(raw.fields) ? raw.fields : {};
  for (const [key, entry] of Object.entries(fields)) {
    if (!Object.hasOwn(FIELD_INDEX, key) || !FIELD_INDEX[key].ai) { rejected.push({ key, reason: 'unknown_field' }); continue; }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) { rejected.push({ key, reason: 'bad_entry' }); continue; }
    const d = FIELD_INDEX[key];
    let v = entry.value;
    if (v === null || v === undefined || v === '') continue;                    // missing -> user fills it
    v = truncate(d, v);
    const parsed = d.schema.safeParse(v);
    if (!parsed.success) { rejected.push({ key, reason: 'invalid_value' }); continue; }
    const f = entry.flag && typeof entry.flag === 'object' && entry.flag.type === 'needs_review'
      ? { type: 'needs_review', note: clip(entry.flag.note, 300) } : null;
    accepted[key] = { value: parsed.data, flag: f, sourceRef: clip(entry.sourceRef, 120) };
  }
  const m = raw && typeof raw.meta === 'object' && raw.meta !== null ? raw.meta : {};
  const meta = {
    slideCount: Number.isInteger(m.slideCount) && m.slideCount >= 0 && m.slideCount <= 2000 ? m.slideCount : null,
    parser: clip(m.parser, 60),
  };
  return { accepted, rejected, meta };
}

/**
 * Decide what to write when applying an analysis. Never overwrites a field the user edited or confirmed
 * (meta.source === 'user'). Returns { set, appliedKeys, missingKeys }.
 */
export function planApply(currentProfile, currentMeta, accepted) {
  const set = {};
  const appliedKeys = [];
  const missingKeys = [];
  for (const key of AI_FIELD_KEYS) {
    const d = FIELD_INDEX[key];
    if (currentMeta?.[key]?.source === 'user') continue;
    const a = accepted[key];
    if (a) {
      set[`profile.${d.group}.${key}`] = a.value;
      set[`fieldMeta.${key}`] = { state: a.flag ? 'needs_review' : 'ai_extracted', source: 'ai', note: a.flag?.note ?? null, sourceRef: a.sourceRef };
      appliedKeys.push(key);
    } else if (!isFilled(currentProfile[d.group]?.[key]) && d.key !== 'seekingInvestment') {
      set[`fieldMeta.${key}`] = { state: 'missing', source: 'ai', note: null, sourceRef: null };
      missingKeys.push(key);
    }
  }
  return { set, appliedKeys, missingKeys };
}

export function reviewCounts(meta = {}) {
  const v = Object.values(meta);
  return {
    aiExtractedCount: v.filter((m) => m.source === 'ai' && m.state !== 'missing').length,
    needsReviewCount: v.filter((m) => m.state === 'needs_review').length,
    missingCount: v.filter((m) => m.state === 'missing').length,
  };
}
