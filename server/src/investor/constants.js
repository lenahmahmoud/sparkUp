export const STEPS = ['overview', 'ticket', 'preferences', 'geographic', 'investments', 'links', 'review', 'published'];
export const STEP_NUMBER = Object.fromEntries(STEPS.map((s, i) => [s, i + 1]));

export const CLASSIFICATIONS = ['individual', 'angel', 'investment_professional', 'vc_firm', 'other_organization'];
export const ORG_REQUIRED_CLASSIFICATIONS = ['vc_firm', 'other_organization'];

export const CURRENCIES = ['USD'];
export const DEPLOYMENT_TARGETS = ['3-5'];   // only option visible in the UI; add values here when the designer shows the full dropdown

export const STAGES = ['idea', 'mvp', 'pre_seed', 'seed', 'series_a', 'series_b_plus'];
export const SECTORS = {
  ai_ml: 'AI & Machine Learning',
  fintech: 'FinTech',
  saas: 'SaaS',
  healthtech: 'HealthTech',
  edtech: 'EdTech',
  ecommerce: 'E-commerce',
  cybersecurity: 'Cybersecurity',
  climatetech: 'ClimateTech',
  consumer_products: 'Consumer Products',
  developer_tools: 'Developer Tools',
};
export const SECTOR_KEYS = Object.keys(SECTORS);

export const SCOPES = ['local', 'regional', 'global'];

export const INVESTMENT_ROLES = ['angel', 'co_investor', 'syndicate_lead', 'follow_on_participant', 'board_advisor'];
export const INVESTMENT_STATUSES = ['active', 'upround', 'exited', 'written_off'];

export const LIMITS = {
  MAX_INVESTMENTS: 50,
  MAX_COUNTRIES: 30,
  MAX_KEYWORDS: 10,
  MAX_CUSTOM_SECTORS: 5,
  MIN_INVESTED_YEAR: 1990,
};

/** Step that owns each required field (used to block "Continue" and to tell the UI where to go). */
export const STEP_OF_GROUP = {
  identity: 'overview', organization: 'overview', ticket: 'ticket', preferences: 'preferences',
  geographic: 'geographic', track: 'investments', links: 'links',
};

export const STAGE_LABELS = {
  idea: 'Idea',
  mvp: 'MVP',
  pre_seed: 'Pre-Seed',
  seed: 'Seed',
  series_a: 'Series A',
  series_b_plus: 'Series B and Beyond',
};

export const SCOPE_LABELS = {
  local: 'Local / Domestic',
  regional: 'Regional',
  global: 'Global / Borderless',
};

export const CLASSIFICATION_LABELS = {
  individual: 'Individual Investor',
  angel: 'Angel Investor',
  investment_professional: 'Investment Professional',
  vc_firm: 'Venture Capital Firm',
  other_organization: 'Other Investment Organization',
};
