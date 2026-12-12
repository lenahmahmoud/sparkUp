// Phase 2/5 mock. Deterministic, no real data.
function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h;
}

const label = (s) => (s >= 90 ? 'Strong match' : s >= 80 ? 'Good match' : 'Potential match');

export function getInvestorMatchSummary({ investorId, discoverable }) {
  const h = hash(String(investorId));
  return { matchedStartupsCount: discoverable ? 8 + (h % 25) : 0, enabled: Boolean(discoverable), source: 'mock' };
}

/** Numbers shown on the set-up steps (step 2 ticket, step 3 preferences, step 4 geographic). All MOCK. */
export function getInsights({ investorId, sweetSpotUsd }) {
  const h = hash(String(investorId));
  return {
    ticket: { medianCheckUsd: 50000, activeDealsMatching: 40 + (h % 150), sweetSpotUsd: sweetSpotUsd ?? null },
    preferences: { upcomingAllocations: 5 + (h % 20), compatibilityPercent: 80 + (h % 20) },
    geographic: { globalPipelinePercent: 78, qualifiedDeals: 3420, corridors: 38 },
    source: 'mock',
  };
}

/** "AI Match Engine" box on the public profile: how well THIS investor fits the VIEWER. MOCK. */
export function getInvestorCompatibility(viewerId, investorId) {
  const h = hash(`${viewerId}:${investorId}`);
  const score = 70 + (h % 30);
  return {
    score,
    label: label(score),
    breakdown: {
      sectorCohesion: 75 + (hash(`s${h}`) % 25),
      stageCheckFit: 70 + (hash(`c${h}`) % 30),
    },
    explanation: 'Based on sector, stage and ticket-size overlap.',
    source: 'mock',
  };
}

