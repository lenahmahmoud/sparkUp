import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { isSafeHttpUrl, isFilled } from '../startup/fields.js';   // EXISTING startup file: imported only, never edited
import * as C from './constants.js';
import { isCountryCode } from './countries.js';

/* ---------- primitive builders (same style as the startup registry) ---------- */
const CTRL_LINE = /[\u0000-\u001F\u007F]/;
const CTRL_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
export const line = (min, max) => z.string().trim().min(min).max(max).refine((v) => !CTRL_LINE.test(v), 'Invalid characters');
export const text = (min, max) => z.string().trim().min(min).max(max).refine((v) => !CTRL_TEXT.test(v), 'Invalid characters');
const NO_WS_CTRL = /[\u0000-\u0020\u007F]/;
export const httpUrl = () => z.string().trim().max(300)
  .refine((v) => !NO_WS_CTRL.test(v), 'Enter a valid http(s) URL')       // a URL parser silently strips tabs/newlines: reject them
  .refine(isSafeHttpUrl, 'Enter a valid http(s) URL');
const hostIs = (domains) => (v) => { try { const h = new URL(v).hostname.toLowerCase(); return domains.some((d) => h === d || h.endsWith('.' + d)); } catch { return false; } };
const linkedinUrlSchema = () => httpUrl().refine(hostIs(['linkedin.com']), 'Must be a linkedin.com URL');
const xUrlSchema = () => httpUrl().refine(hostIs(['x.com', 'twitter.com']), 'Must be an x.com or twitter.com URL');
const usd = z.number().int().min(1).max(1e10);
const unique = (a) => new Set(a).size === a.length;
const uniqueCI = (a) => new Set(a.map((x) => x.toLowerCase())).size === a.length;

const def = (schema, opts = {}) => ({ schema, nullable: true, default: null, ...opts });
const arr = (item, max, check) => {
  let s = z.array(item).max(max);
  if (check) s = s.refine(check.fn, check.msg);
  return { schema: s, nullable: false, default: [] };
};
const bool = () => ({ schema: z.boolean(), nullable: false, default: false });

const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const PRESET_SQUASHED = [...Object.keys(C.SECTORS), ...Object.values(C.SECTORS)].map(squash);   // keys AND labels, punctuation-insensitive
const ORG = 'org';   // requiredWhen marker: classification is vc_firm or other_organization

/* ---------- THE INVESTOR FIELD REGISTRY (keys are "group.field") ---------- */
export const FIELDS = {
  identity: {
    classification:  def(z.enum(C.CLASSIFICATIONS), { required: true }),
    professionalTitle: def(line(2, 80)),
    location:        def(line(2, 100), { required: true }),
    bio:             def(text(1, 500)),
  },
  organization: {
    firmName:            def(line(2, 100), { requiredWhen: ORG }),
    representativeName:  def(line(2, 80)),
    representativeTitle: def(line(2, 80), { requiredWhen: ORG }),
    bio:                 def(text(1, 500)),
  },
  ticket: {
    currency:             { schema: z.enum(C.CURRENCIES), nullable: false, default: 'USD' },
    minCheckUsd:          def(usd, { required: true }),
    maxCheckUsd:          def(usd, { required: true }),
    followOnInvestments:  bool(),
    annualDeploymentTarget: def(z.enum(C.DEPLOYMENT_TARGETS)),
  },
  preferences: {
    stages:        arr(z.enum(C.STAGES), 6, { fn: unique, msg: 'Duplicate values' }),
    sectors:       arr(z.enum(C.SECTOR_KEYS), 10, { fn: unique, msg: 'Duplicate values' }),
    customSectors: arr(line(2, 40), C.LIMITS.MAX_CUSTOM_SECTORS, {
      fn: (a) => uniqueCI(a) && a.every((x) => !PRESET_SQUASHED.includes(squash(x))), msg: 'Duplicate or already in the list',
    }),
    keywords:      arr(line(2, 40), C.LIMITS.MAX_KEYWORDS, { fn: uniqueCI, msg: 'Duplicate values' }),
  },
  geographic: {
    scope:        def(z.enum(C.SCOPES), { required: true }),
    countries:    arr(z.string().refine(isCountryCode, 'Unknown country code'), C.LIMITS.MAX_COUNTRIES, { fn: unique, msg: 'Duplicate values' }),
  },
  links: {
    linkedinUrl:        def(linkedinUrlSchema()),
    personalWebsiteUrl: def(httpUrl()),
    companyWebsiteUrl:  def(httpUrl(), { requiredWhen: ORG }),
    xUrl:               def(xUrlSchema()),
  },
  track: {
    noPreviousInvestments: bool(),
  },
};

export const GROUPS = Object.keys(FIELDS);
export const FIELD_INDEX = {};
for (const g of GROUPS) for (const [k, d] of Object.entries(FIELDS[g])) FIELD_INDEX[`${g}.${k}`] = { group: g, key: k, id: `${g}.${k}`, ...d };

export const valueSchema = (d) => (d.nullable ? d.schema.nullable() : d.schema);

export function profileDefaults() {
  const p = {};
  for (const g of GROUPS) { p[g] = {}; for (const [k, d] of Object.entries(FIELDS[g])) p[g][k] = structuredClone(d.default); }
  return p;
}
export function normalizeProfile(raw = {}) {
  const base = profileDefaults();
  for (const g of GROUPS) for (const k of Object.keys(FIELDS[g])) { const v = raw?.[g]?.[k]; if (v !== undefined) base[g][k] = v; }
  return base;
}

/* ---------- PATCH body schema (strict) ---------- */
const groupSchemas = {};
for (const g of GROUPS) {
  const shape = {};
  for (const [k, d] of Object.entries(FIELDS[g])) shape[k] = valueSchema(d).optional();
  groupSchemas[g] = z.object(shape).strict().optional();
}
export const patchSchema = z.object(groupSchemas).strict()
  .refine((b) => Object.values(b).some((g) => g && Object.keys(g).length > 0), 'Send at least one field');

/* ---------- rules ---------- */
export const isOrgType = (profile) => C.ORG_REQUIRED_CLASSIFICATIONS.includes(profile.identity.classification);

/** Required-field issues: [{ key:'group.field', step, message }]. */
export function requiredIssues(profile) {
  const out = [];
  const add = (id, message = 'Required') => out.push({ key: id, step: C.STEP_OF_GROUP[id.split('.')[0]], message });
  for (const [id, d] of Object.entries(FIELD_INDEX)) {
    let needed = d.required === true;
    if (d.requiredWhen === ORG) needed = isOrgType(profile);
    if (needed && !isFilled(profile[d.group][d.key])) add(id);
  }
  if (profile.preferences.stages.length < 1) add('preferences.stages', 'Select at least one stage');
  if (profile.preferences.sectors.length + profile.preferences.customSectors.length < 1) add('preferences.sectors', 'Select at least one sector');
  if (['local', 'regional'].includes(profile.geographic.scope) && profile.geographic.countries.length < 1) add('geographic.countries', 'Select at least one country');
  return out;
}

/** Cross-field rules: [{ key, message }]. investmentsCount comes from the investments array. */
export function crossIssues(profile, investmentsCount = 0) {
  const out = [];
  const { minCheckUsd, maxCheckUsd } = profile.ticket;
  if (minCheckUsd != null && maxCheckUsd != null && minCheckUsd > maxCheckUsd) out.push({ key: 'ticket.maxCheckUsd', message: 'Maximum must be greater than or equal to the minimum' });
  if (profile.track.noPreviousInvestments && investmentsCount > 0) out.push({ key: 'track.noPreviousInvestments', message: 'Remove your investments first' });
  return out;
}

/** Issues that block moving FORWARD to a step: every required field of an earlier step must be filled. */
export function issuesBeforeStep(profile, targetStep) {
  const t = C.STEP_NUMBER[targetStep];
  return requiredIssues(profile).filter((i) => C.STEP_NUMBER[i.step] < t);
}

/** Derived (never stored) */
export const SWEET_SPOT_BENCHMARK_USD = 50000;   // mock platform median, see matching mock
export function sweetSpotUsd(profile) {
  const { minCheckUsd: lo, maxCheckUsd: hi } = profile.ticket;
  if (lo == null || hi == null || lo > hi) return null;
  return Math.min(Math.max(SWEET_SPOT_BENCHMARK_USD, lo), hi);
}

/* ---------- readiness % (PROVISIONAL) ---------- */
export function computeReadiness({ profile, investmentsCount }) {
  const items = [];
  const add = (id, filled) => items.push({ id, filled: Boolean(filled) });
  const p = profile;
  add('classification', p.identity.classification); add('location', p.identity.location);
  add('professionalTitle', p.identity.professionalTitle); add('bio', p.identity.bio);
  add('checkSize', p.ticket.minCheckUsd != null && p.ticket.maxCheckUsd != null);
  add('annualDeploymentTarget', p.ticket.annualDeploymentTarget);
  add('stages', p.preferences.stages.length); add('sectors', p.preferences.sectors.length + p.preferences.customSectors.length);
  add('keywords', p.preferences.keywords.length);
  add('scope', p.geographic.scope);
  if (['local', 'regional'].includes(p.geographic.scope)) add('countries', p.geographic.countries.length);
  add('investments', investmentsCount > 0 || p.track.noPreviousInvestments);
  add('linkedinUrl', p.links.linkedinUrl); add('personalWebsiteUrl', p.links.personalWebsiteUrl);
  if (isOrgType(p)) { add('firmName', p.organization.firmName); add('representativeTitle', p.organization.representativeTitle); add('companyWebsiteUrl', p.links.companyWebsiteUrl); }
  const filled = items.filter((i) => i.filled).length;
  return { percent: Math.round((filled / items.length) * 100), missing: items.filter((i) => !i.filled).map((i) => i.id) };
}

/* ---------- PATCH planning (pure): dotted $set map, unchanged values ignored ---------- */
export function planPatch(body, currentProfile) {
  const set = {}; const touched = [];
  for (const [group, fields] of Object.entries(body)) for (const [key, value] of Object.entries(fields || {})) {
    if (value === undefined) continue;
    if (isDeepStrictEqual(value, currentProfile[group]?.[key])) continue;
    set[`profile.${group}.${key}`] = value; touched.push(`${group}.${key}`);
  }
  return { set, touched };
}
