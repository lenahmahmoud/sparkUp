export function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i += 1) {
    h = ((h * 33) + str.charCodeAt(i)) >>> 0;
  }
  return h >>> 0;
}

export function getStartupMatchSummary(startup, completionPercent) {
  const matchedInvestorsCount = 12 + (hash(String(startup?._id ?? '')) % 40);
  let discoveryTier = 'Standard';
  if (completionPercent >= 80) discoveryTier = 'Premium';
  else if (completionPercent >= 50) discoveryTier = 'Enhanced';
  return { matchedInvestorsCount, discoveryTier, source: 'mock' };
}

export function getCompatibility(viewerUserId, startup) {
  const startupId = String(startup?._id ?? '');
  const score = 70 + (hash(`${String(viewerUserId ?? '')}:${startupId}`) % 30);
  let label = 'Potential match';
  if (score >= 90) label = 'Strong match';
  else if (score >= 80) label = 'Good match';
  const category =
    startup?.profile?.basics?.category ||
    startup?.profile?.basics?.stage ||
    'stage';
  return {
    score,
    label,
    explanation: `Based on your profile and this startup's ${category} focus.`,
    sharedNetwork: null,
    source: 'mock',
  };
}

export const matching = { hash, getStartupMatchSummary, getCompatibility };
