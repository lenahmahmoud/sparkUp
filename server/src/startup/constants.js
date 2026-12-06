export const STEPS = ['upload', 'processing', 'review', 'complete', 'preview', 'confirmation'];
export const STEP_NUMBER = Object.fromEntries(STEPS.map((s, i) => [s, i + 1]));

export const STAGES = ['idea', 'mvp', 'launched'];
export const EMPLOYEE_RANGES = ['1-10', '11-50', '51-200', '201-500', '501+'];
export const ROUND_TYPES = ['pre_seed', 'seed', 'series_a', 'series_b', 'series_c_plus', 'bridge', 'other'];
export const INSTRUMENTS = ['safe_post_money', 'safe_pre_money', 'convertible_note', 'equity', 'other'];
export const COLLAB_TYPES = ['full_time', 'part_time', 'freelance'];
export const COMPENSATION_TYPES = ['paid', 'equity', 'both'];

export const LIMITS = {
  DECK_BYTES: 25 * 1024 * 1024,
  LOGO_BYTES: 2 * 1024 * 1024,
};

export const RESERVED_SLUGS = new Set([
  'me', 'new', 'setup', 'search', 'discover', 'api', 'admin', 'startup', 'startups', 'login', 'signup', 'null', 'undefined',
]);

export const AI_STAGE_DEFS = [
  { key: 'reading', label: 'Reading pitch deck & document structure' },
  { key: 'extracting_basics', label: 'Extracting startup basics & problem/solution' },
  { key: 'organizing_market', label: 'Organizing market size, traction & business model' },
  { key: 'preparing_fields', label: 'Preparing editable fields & stage verification' },
];
