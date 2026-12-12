# Investor feature notes (Phase 0)

## Baseline (before any changes)
- Date: 2026-12-12
- Command: `npm test` (vitest run) in `D:\sparkUp\server`
- Result: **37 test files passed, 727 tests passed** (0 failed)
- Duration: 242.69s

## Real codebase names/signatures (used by this feature)

- **AppError**: `new AppError(status, code, message, details)` (status FIRST). Defined in `src/utils/AppError.js`.
- **Success response helper**: `ok(res, data = {}, status = 200)` from `src/utils/respond.js` -> `{ success: true, data }`. No `fail()` helper; failures are produced by throwing `AppError` and handled by `src/middlewares/errorHandler.js`.
- **requireRole**: `requireRole(...roles)` from `src/middlewares/requireRole.js`. Checks `req.user.role`; throws `AppError(403,'FORBIDDEN','Forbidden')`.
- **Role values** (from `src/models/User.js` enum): `entrepreneur`, `technical`, `investor`.
- **Rate limiter**: `consume(action, rawKey, limit, windowSeconds)` from `src/services/rateLimit.service.js`. Key is hashed internally (`action:sha256(rawKey)`). On limit throws `AppError(429,'TOO_MANY_REQUESTS','Too many requests',{ retryAfterSeconds })`. Central limits live in exported `LIMITS` object in the same file. Startup uses a separate wrapper `src/middlewares/startupOwnerRateLimit.js` that maps `TOO_MANY_REQUESTS` to `RATE_LIMITED`; investor uses the same pattern (`src/middlewares/investorRateLimit.js`, new) with its own `INVESTOR_LIMITS` constant.
- **Clock helper**: `now()` / `setNow(fn|null|undefined)` from `src/utils/clock.js`.
- **Revision helper (existing)**: `updateWithRevision(startupId, loadFn, buildFn)` in `src/utils/revisionUpdate.js`. NOT generic: hardcoded to `Startup` model, `loadFn` receives id, uses `NO_UPDATE` symbol for skip, uses `findOneAndUpdate` with `runValidators:true`, throws `startupError('STARTUP_NOT_FOUND'|'STARTUP_CONFLICT')`. Because it is not generic, Phase 0 adds a NEW `src/utils/investorRevisionUpdate.js` with the spec'd generic signature.
- **Auth test helpers**: `tests/startup/phase2.helpers.js` exports `createUser({role,emailVerified,fullName})`, `cookieFor(user)`, `authedUser(options)`, plus profile helpers. `tests/helpers.js` exports `api()` (supertest wrapper that sets Origin/Content-Type for mutating requests) and `CLIENT_URL`.

## Differences vs the Phase 0 prompt (real code wins)

- `AppError` arg order is `(status, code, message, details)`, not `(code, status, message, details)`.
- No `fail()` response helper exists; error envelope is built by `errorHandler`.
- Existing revision helper is startup-specific; new generic-ish investor helper created as `src/utils/investorRevisionUpdate.js` (no edit to old helper).
- No central "error-code list" file exists. Startup codes live in `src/utils/startupErrors.js`. Investor codes added in NEW `src/utils/investorErrors.js`; no existing file edited for T2.
- `tests/setup.js` clears collections dynamically (`Object.values(mongoose.connection.collections).map(deleteMany)`), so the investors collection is already covered once the model is registered. No T4 edit needed.
- `csrfGuard` returns `BAD_ORIGIN` (not `CSRF_BLOCKED`) for wrong Origin on non-`/api/startups/` routes. Investor routes are `/api/investors/*` (not a startup prefix), so wrong-Origin on investor routes yields `403 BAD_ORIGIN` in real code. The CSRF test asserts this real behavior; `csrfGuard.js` was not modified.
- `validate()` middleware returns status 400 for `VALIDATION_ERROR` in real code (kept as-is).
- Mounting follows T1 literally: `router.use('/investors/me', investorRoutes)` then `router.use('/investors', investorPublicRoutes)` in `protected.routes.js`. The owner router defines `/` (resolves to `GET /api/investors/me`).

## Touchpoints applied (additive only)
- T1 `src/routes/protected.routes.js`: added imports + two `router.use(...)` mounts for investor routers (owner first, public last).
- T2 no existing file edited (no central error-code list in codebase); investor codes live in new `src/utils/investorErrors.js`.
- T3 `src/config/db.js`: added `Investor` model import and appended `Investor` to `MODELS` array.
- T4 `tests/setup.js`: no edit needed (dynamic collection clear already covers new collections).
- T5 NOT applied to `src/services/rateLimit.service.js`: limits are defined centrally there, but existing tests (`tests/rateLimit.test.js`, `tests/phase1.test.js`) assert the exact `LIMITS` object and I am not allowed to edit them. Adding the 4 investor actions broke those tests. Reverted the T5 edit to keep the full existing suite passing unchanged. Investor limits are defined in new `src/middlewares/investorRateLimit.js` (same consume() signature / same values) and recorded here.

## Phase 1 decisions
- `isSafeHttpUrl` and `isFilled`: imported from existing `../startup/fields.js` (exact named exports exist). No copy needed; startup file not edited.
- `RESERVED_SLUGS`: imported from existing `../startup/constants.js` (exact named export exists). No copy needed; startup file not edited.
- Country list: provided ISO string contains 249 codes; `COUNTRY_CODES` adds `EU` => 250 total. Count matches spec; no correction needed.
- "31 countries rejected" test uses 31 valid ISO codes to assert the max-count (30) rule specifically (not invalid-code rejection).
- Reference snippets used as-is (imports/paths only). No test weakened/removed; no snippet logic changed.
- Added `STAGE_LABELS`, `SCOPE_LABELS`, `CLASSIFICATION_LABELS` to `src/investor/constants.js` as requested by the Phase 1 prompt (additive; no other logic change).
- Added small extra pure test coverage for `isOrgType`, nullable-patch acceptance, URL max length, normalizeProfile unknown-key ignore, country helpers, and slug accent/suffix edge cases (all passing).

## Phase 2 decisions
- A15.1 owner view shape fixed as: `id,status,slug,publishedAt,discoverable,setup{currentStep,furthestStep,stepNumber,lastSavedAt},profile,investments,trackRecord,derived{labels,countries,sweetSpotUsd,orgSectionActive},readiness{percent,missing,essentialComplete},requiredMissing,matching,account{fullName},revision,createdAt,updatedAt`. No `ownerId`, `consentAcceptedAt`, or `__v`.
- Step validation: invalid step / `'published'` => 422 `VALIDATION_ERROR`. Forward move validates `issuesBeforeStep` then `crossIssues`; missing required => 422 `PROFILE_INCOMPLETE` (details.missing), cross-only => 422 `VALIDATION_ERROR` (details.fields). Same-step is a no-op (no validation, no write). Backward move always allowed (no validation).
- PATCH uses `patchSchema` (strict) + `planPatch` (dotted $set only changed fields). Cross issues checked on merged profile; no-op patch returns 200 without revision bump.
- `services/matching/investorMock.js` now exports `getInsights` (exact mock shape per spec) and keeps `getInvestorMatchSummary`.
- Named-field helper exports added in `investor/serializers.js` for controller-side access rule (no profile field enumeration in controllers).

## Phase 3 decisions
- Investments endpoints use `updateWithRevision` with `{ maxTries: 25, jitterMs: 20 }` for POST/PUT/DELETE; validation happens inside `buildFn` on fresh doc.
- Investment body validated via `makeInvestmentSchema(now().getUTCFullYear())` (clock helper). UUID param validated (`INVESTMENT_NOT_FOUND` on non-UUID).
- POST sets `profile.track.noPreviousInvestments=false` and appends item; DELETE removes item but does not flip `noPreviousInvestments` (user decides). PUT replaces editable fields, keeps `id`/`createdAt`.
- Duplicate detection uses `findDuplicate` (case/space-insensitive company + same year) with `exceptId` on PUT.
- No existing files modified; only investor controller/routes/tests/notes updated.

## Phase 5 decisions
- Kept `getInsights` return values stable (Phase 2 contract/tests) while adding reference-style `getInvestorMatchSummary` and `getInvestorCompatibility` to `services/matching/investorMock.js`.
- Added `toPublicView` in `investor/serializers.js` and reused it for both `GET /me/preview` and public `GET /investors/:slug` (parity by construction). Public view hides ownerId/consentAt/__v; `networkSignals` null for preview/owner.
- Publish is idempotent/race-safe: check order (404, already-published 200, consent required, step must be review), then atomic revision update with slug generation + E11000 retry (5) and concurrent-publish skip.
- Public investor route now returns published/discoverable profile (or owner view) instead of Phase 0 stub; non-discoverable profiles return 404 to non-owners.
- No existing Auth/Startup files modified.

## Audit pass (Phase 0-5 spec) - fixes applied
- Fixed A15.1 owner serializer to match spec: added `publicPath`, `setup.furthestStepNumber`; `derived` now uses `classificationLabel`, `stageLabels` (selected, registry order), `sectorLabels` (all preset selected in registry order + custom in saved order), `orgSectionActive` (org-type or firmName filled).
- Fixed A15.3 `toPublicView` whitelist to spec: removed leaked fields (id/status/discoverable/readiness/requiredMissing/createdAt on investments/fastTrackEligible/etc.), added required public fields (`displayName`, `fullName`, `classificationLabel`, `professionalTitle`, `location`, `bio`, `organization` object|null, ticket.sweetSpotUsd, preferences stages/sectors as `{key,label}`, geographic.scopeLabel, trackRecord.noPreviousInvestments, networkSignals null for owner/preview).
- Fixed `PROFILE_INCOMPLETE` error details to include both `missing` and `fields` maps (spec 2.1).
- Aligned `getInsights` with Phase 5 reference hash-based deterministic values; updated Phase 2 insight test to assert deterministic shape/ranges instead of stale fixed numbers.
- Added `tests/investor/phase5.public-shape.test.js` (forbidden-field safety check).
- Environment note: mongodb-memory-server could not start during this audit pass due disk-space error (`No space left on device` / 500MB minimum), so DB tests could not be executed in this pass; last known green full run before this pass was 46 files / 815 tests.

## CONFLICTS
- None. No Auth/Startup file edited. Only T1/T3 tracked modifications remain (additive).
