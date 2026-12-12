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

## Phase 7 regression, documentation, and E2E (2026-12-12)
- Workspace: `C:\Users\BMT\Desktop\sparkUp\server` (original Desktop project; no worktree).
- Baseline before Phase 7: **49 test files / 829 tests passed, 0 failed, 0 skipped**.
- Added `tests/investor/e2e.test.js`: one long supertest flow covering all nine Phase 7 scenarios (Auth registration/verification, wizard, preview/publish/confirmation, all three viewer roles, visibility, `vc_firm`, duplicate slug/ownership isolation, skip path, and unverified-user 403s).
- Replaced the Phase 0 stub `docs/investor-api.md` with the implemented A12 contract, request schemas, response shapes, error codes, rate limits, and static option lists generated from `investor/constants.js` and `investor/countries.js`.
- Final full suite: **50 test files / 830 tests passed, 0 failed, 0 skipped**.
- Investor suite: **13 test files / 103 tests passed**.
- Auth focused regression: **7 test files / 198 tests passed**.
- Startup focused regression: **25 test files / 483 tests passed** (including Startup e2e, uploads, and public profile).
- Existing tracked feature files in the Investor commit: T1 `src/routes/protected.routes.js` (additive imports + two mounts) and T3 `src/config/db.js` (Investor import + appended to `MODELS`; the array line changed only to append the model). T2/T4/T5 remain no-op for the reasons recorded above.
- No Auth, Startup, frontend, `.env`, or unrelated file was modified in Phase 7. `GET /api/startups/me`, Startup public profile routes, and Startup upload tests remain green.

## Phase 8 hardening and final checklist (2026-12-12)
- Workspace: `C:\Users\BMT\Desktop\sparkUp\server` (original Desktop project). No worktree or alternate implementation workspace was used.
- Phase 8 baseline before adding tests: **50 test files / 830 tests passed, 0 failed, 0 skipped**.
- Phase 8 added only `tests/investor/phase8.test.js` (13 tests) and this notes section. No existing source, model, route, serializer, middleware, test, `.env`, or frontend file was modified for Phase 8.
- Investor suite after Phase 8: **14 test files / 116 tests passed**.
- Clean-state snapshot outside the original repository (copy of the current working tree including uncommitted Phase 6/7/8 files and `node_modules`): **51 test files / 843 tests passed, 0 failed, 0 skipped**. The snapshot was used only for verification, never for implementation.
- Final full suite in the original project after all Phase 8 code/test changes: **51 test files / 843 tests passed, 0 failed, 0 skipped**.

### 8.1 Security checklist
| Item | Result | Evidence |
|---|---|---|
| Every `/api/investors` route is inside the protected router; no cookie -> 401 | **PASS** | `tests/investor/phase8.test.js` enumerates all 12 owner routes and the public profile route without a session (401 `UNAUTHENTICATED`). The same test asserts `requireAuth` is mounted before both investor routers in `protected.routes.js`. |
| Owner routes reject entrepreneur/developer (403); public route accepts all roles | **PASS** | `phase8.test.js` calls every owner route as `entrepreneur` and `technical` (403 `FORBIDDEN`) and reads a published profile as `investor`, `entrepreneur`, and `technical` (200). `phase6.test.js` covers the same public-role rule. |
| No route accepts an owner/investor document id from the client as authority | **PASS** | `phase8.test.js` sends `ownerId` as a query parameter on `setup/start` and `PATCH /profile`; ownership remains derived from `req.user._id` and the other user's document is unchanged. A body `ownerId` is rejected with 422. Passing an investor document id as `:investmentId` returns 404 `INVESTMENT_NOT_FOUND`. Source inspection: `ownerId` in the controller comes from `req.user._id` or the persisted document; route params are only `:slug` and `:investmentId`. |
| Mass assignment is rejected with 422 | **PASS** | `phase8.test.js` sends a combined `status/slug/investments/revision/ownerId/fullName` payload (and group-nested variants) to `PATCH /me/profile`; all are 422 `VALIDATION_ERROR`, and the stored document keeps `status=draft`, no slug, revision 0, no investments, and the original owner. `audit.gaps.test.js` also covers the individual fields. |
| NoSQL operators and `$`/dotted keys are rejected with 422 | **PASS** | Strict Zod schemas (`patchSchema`, investment schema, publish, visibility, step bodies). `phase8.test.js` covers `{"$ne":null}`, `{"$gt":""}`, `$where`, top-level `$set`, dotted body keys, and dotted keys inside groups across all investor body paths. Stored data is unchanged. |
| Investments change only through their dedicated endpoints | **PASS** | `PATCH /me/profile` with `investments` is 422 and cannot alter the array. `phase8.test.js` proves another investor's `PUT`/`DELETE` on an investment id returns 404; `phase3.test.js` covers the same isolation for delete/cross-owner access. |
| URL validation: only HTTP/HTTPS, plain text, no backend HTML | **PASS** | `httpUrl()` reuses `isSafeHttpUrl` from `startup/fields.js`. Unit coverage in `fields.test.js` plus API coverage in `phase8.test.js` rejects `javascript:`, `ftp:`, `data:`, spaces, scheme-relative, malformed, and non-LinkedIn hosts. Valid URLs and a `<script>` bio are stored/returned unchanged as JSON strings. `phase8.test.js` source-checks the investor controllers/serializer for `res.send(`, `res.render(`, `innerHTML`, and HTML content types. |
| Phase 6 public-view absence/privacy tests exist and pass | **PASS** | `phase5.public-shape.test.js` checks forbidden fields; `phase6.test.js` asserts the exact public key set and 404 parity; `e2e.test.js` exercises all viewer roles. No serializer change was needed for Phase 8. |
| Logs contain no request bodies or file bytes | **PASS** | `createApp.js` installs no request-body/access logger. `errorHandler.js` logs only `err.name` and `err.code`. `phase8.test.js` injects an internal error containing a connection string/secret and asserts it never appears in the response or `console.error`; a validation payload marker is also never logged. `tests/startup/hardening.test.js` covers the shared logging path. |
| `errorHandler` responses contain no stack traces | **PASS** | `phase8.test.js` forces an investor 500 and asserts the exact safe envelope `{ code: 'INTERNAL_ERROR', message: 'Internal server error' }` with no stack, secret, or raw error text. `tests/middleware.test.js` and `tests/startup/hardening.test.js` cover the same behavior. |
| `env.js` and existing controller/model/route/serializer/test files unchanged by Phase 8 | **PASS** | `git status`/`git diff` show no Phase 8 edits to existing files. The only pre-existing modified controller is `investorPublic.controller.js`, which is the uncommitted Phase 6 slug-validation work; Phase 8 did not change it. New files are `phase8.test.js` and this notes section only. |

### 8.2 Matching mock status and AI-team questions
- Inspected `src/services/matching/investorMock.js`. It remains a deterministic mock with the required three-function contract:
  - `getInvestorMatchSummary({ investorId, discoverable })` -> `{ matchedStartupsCount, enabled, source: 'mock' }`
  - `getInsights({ investorId, sweetSpotUsd })` -> ticket/preferences/geographic mock values plus `source: 'mock'`
  - `getInvestorCompatibility(viewerId, investorId)` -> `{ score, label, breakdown, explanation, source: 'mock' }`
- No real matching/AI provider exists in this repository. No provider, credential, endpoint, response contract, environment variable, or registry entry was invented. The mock was not replaced or weakened.
- The registry remains the source of truth: future AI work must add any new investor field to `src/investor/fields.js` (Phase 1) first, then update the AI contract.
- Questions for the AI team:
  1. Which investor profile fields are required as input: stages, sectors, keywords, ticket range, geographic preferences, or additional fields?
  2. What score scale is returned (for example 0-100 or 0-1), and is it an integer or decimal?
  3. What are the official breakdown names and their weights (the mock currently uses `sectorCohesion` and `stageCheckFit`)?
  4. Does compatibility require the viewer's startup profile, or only the viewer id and investor id?
  5. What latency should the frontend expect, and is the call synchronous or job-based?
  6. How often should "upcoming allocations" and the "dealflow forecast" be refreshed, and what timezone/caching rules apply?
- Real AI integration remains **NOT DONE** because the provider does not exist.

### 8.3 Final checks
- `npm test` in the original project: **51 test files passed, 843 tests passed, 0 failed, 0 skipped**.
- Clean-state snapshot outside the repository: **51 test files passed, 843 tests passed, 0 failed, 0 skipped**; results match the original project.
- `docs/investor-notes.md` and `docs/investor-api.md` exist. `investor-api.md` lists all 13 implemented investor endpoints (12 owner + 1 public) with matching methods, auth, bodies, status codes, and option lists.
- Manual Postman walkthrough: **PENDING USER ACTION**. A complete request-by-request plan is provided in the Phase 8 final report; it was not executed because the Postman UI is not operated by this agent. No manual pass is claimed.

## CONFLICTS
- None. No Auth/Startup file edited. Only T1/T3 tracked modifications remain (additive). (This statement covers Phases 0-5; Phase 9 adds tests and documentation only.)

## Phase 9 final completion and release readiness (2026-12-12)
- Workspace: `C:\Users\BMT\Desktop\sparkUp` (original Desktop project). Branch `main`, HEAD `7b6090f`. No worktree, alternate checkout, commit, push, reset, clean, or stash was used.
- Phase 9 baseline before changes: **51 test files / 843 tests passed, 0 failed, 0 skipped**.
- Phase 9 changes:
  - Added an explicit authenticated-session restoration assertion (`GET /api/auth/session`) to `tests/investor/e2e.test.js`, completing the Phase 7 E2E item list.
  - Added a `tests/phase6.test.js` regression test proving expired and wrong-audience Google credentials map to `401 GOOGLE_TOKEN_INVALID` (the existing tests already assert the configured audience is passed to `verifyIdToken`).
  - Added `docs/auth-api.md`: the missing authentication contract (registration, verification, resend/change email, login/logout, session restore, password reset, Google onboarding/linking, cookies, rate limits, errors, manual-verification status).
  - Added `docs/README.md` as a documentation index and status summary separating implemented, mock, external-dependency, and manual items.
  - Added this Phase 9 section. No production source code was changed in Phase 9.
- Focused Phase 9 run: `tests/phase6.test.js` + `tests/investor/e2e.test.js` -> **2 files / 57 tests passed**.
- Final full suite in the original project after all Phase 9 changes: **51 test files / 844 tests passed, 0 failed, 0 skipped**.
- Clean dependency-install verification: a temporary copy outside the repository, excluding `node_modules` and `.env`, was installed with `npm ci` and run with `npm test` -> **51 test files / 844 tests passed, 0 failed, 0 skipped**. The original project's dependencies and lockfile were not modified.
- Runtime: Node `v25.2.1`, npm `11.17.0`. `package.json` declares `node: "22.x"`. Node 22 is not installed on this machine, so a Node 22 run was not possible. `npm ci` additionally reports that the installed `vitest@5.1.2` declares `^22.12.0 || ^24.0.0 || >=26.0.0`; Node 25 is outside vitest's declared range even though the full suite passes. This is a runtime compatibility warning, not a test failure; use Node 22.12+ for release verification.
- Manual Postman status:
  - Already manually verified by the user: investor registration, email verification, setup start, overview save, ticket save, preferences save, session persistence, Google login with an existing linked account, investor role protection with a technical account, logout and anonymous session restoration.
  - Still pending manual verification: geographic step, investments CRUD, links, preview, publish, confirmation, public profile, visibility, Google onboarding, Google linking.
- External dependencies and limitations:
  - Real investor matching/AI is not implemented. `MATCHING_PROVIDER` accepts only `mock`, and production boot intentionally rejects mock matching, so production deployment is blocked until a real provider mode is supplied by the AI team. The same limitation is documented in `docs/startup-notes.md`.
  - Real Google onboarding/linking has automated mock coverage and one real invalid-credential test, but no manual run with independent Google accounts.
  - Frontend integration has not been performed.
- No test was removed, skipped, weakened, or bypassed. `.env` and frontend files were not modified.
