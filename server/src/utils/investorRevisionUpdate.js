import { investorError } from './investorErrors.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomJitterMs(maxMs) {
  if (!maxMs || maxMs <= 0) return 0;
  return Math.floor(Math.random() * (maxMs + 1));
}

function normalizePlan(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    throw new Error('buildFn must return a plan object');
  }

  if (plan.skip === true) {
    return { skip: true };
  }

  const filter =
    plan.filter && typeof plan.filter === 'object' && !Array.isArray(plan.filter)
      ? { ...plan.filter }
      : {};

  if (!plan.update || typeof plan.update !== 'object' || Array.isArray(plan.update)) {
    throw new Error('buildFn must return { update } when not skipping');
  }

  return { filter, update: { ...plan.update } };
}

export async function updateWithRevision(
  Model,
  id,
  loadFn,
  buildFn,
  { maxTries = 3, jitterMs = 0 } = {}
) {
  for (let attempt = 0; attempt < maxTries; attempt += 1) {
    const doc = await loadFn();

    if (!doc) {
      throw investorError('INVESTOR_NOT_FOUND');
    }

    // All validation must run inside buildFn on the freshly loaded doc.
    const plan = normalizePlan(await buildFn(doc));

    if (plan.skip) {
      return doc;
    }

    const update = { ...plan.update };
    const inc = { ...(update.$inc ?? {}), revision: 1 };
    update.$inc = inc;

    const res = await Model.updateOne(
      { _id: id, revision: doc.revision, ...plan.filter },
      update
    );

    if (res.matchedCount === 1) {
      return Model.findById(id).lean();
    }

    if (attempt < maxTries - 1 && jitterMs > 0) {
      await sleep(randomJitterMs(jitterMs));
    }
  }

  throw investorError('INVESTOR_CONFLICT');
}
