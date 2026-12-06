// Explicit public whitelist for published startup profiles.
// Never add ownerId, emails, storage keys, pitch-deck contents, or raw AI data.
export function serializePublicStartup(startup) {
  const source =
    typeof startup?.toObject === 'function' ? startup.toObject() : startup;
  const basics = source?.profile?.basics ?? {};

  return {
    id: source?._id ? String(source._id) : null,
    slug: source?.slug ?? null,
    status: source?.status ?? null,
    name: basics.name ?? null,
    oneLineDescription: basics.oneLineDescription ?? null,
    category: basics.category ?? null,
    stage: basics.stage ?? null,
    logo: source?.logo ? { available: true } : null,
    deck: source?.deck ? { available: true, locked: true } : null,
    publishedAt: source?.publishedAt ?? null,
  };
}
