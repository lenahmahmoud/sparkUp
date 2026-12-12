import { z } from 'zod';
import * as C from './constants.js';
import { line, text, httpUrl } from './fields.js';

const unique = (a) => new Set(a).size === a.length;
const uniqueCI = (a) => new Set(a.map((x) => x.toLowerCase())).size === a.length;

/** Body of POST /me/investments and PUT /me/investments/:id (PUT replaces all editable fields). */
export function makeInvestmentSchema(currentYear = new Date().getUTCFullYear()) {
  return z.object({
    companyName: line(2, 80),
    websiteUrl: httpUrl().nullable().default(null),
    stage: z.enum(C.STAGES),
    investedYear: z.number().int().min(C.LIMITS.MIN_INVESTED_YEAR).max(currentYear),
    sectors: z.array(line(2, 40)).min(1).max(3).refine(uniqueCI, 'Duplicate values'),
    description: text(1, 240).nullable().default(null),
    roles: z.array(z.enum(C.INVESTMENT_ROLES)).max(5).refine(unique, 'Duplicate values').default([]),
    status: z.enum(C.INVESTMENT_STATUSES).default('active'),
    statusNote: line(1, 40).nullable().default(null),
  }).strict();
}

export const duplicateKey = (inv) => `${inv.companyName.toLowerCase().replace(/\s+/g, ' ').trim()}|${inv.investedYear}`;
export const findDuplicate = (list, candidate, exceptId = null) =>
  list.find((x) => x.id !== exceptId && duplicateKey(x) === duplicateKey(candidate)) ?? null;

/** Public/owner ordering: newest year first, then the order they were added. */
export function sortInvestments(list) {
  return list.map((x, i) => [x, i]).sort((a, b) => b[0].investedYear - a[0].investedYear || a[1] - b[1]).map(([x]) => x);
}
export function summarizeInvestments(list) {
  const count = list.length;
  return { count, exits: list.filter((x) => x.status === 'exited').length, fastTrackEligible: count >= 2 };
}
