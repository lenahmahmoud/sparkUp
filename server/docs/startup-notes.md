# Startup Feature — Implementation Notes

Phase 0 preparation notes for the Startup (Entrepreneur) backend.
This file records the actual repository architecture, the helper names and
signatures that the Startup feature must reuse, and every adaptation made where
the phase text differed from the existing code.

The Authentication feature was not rebuilt or replaced.

## 1. Actual backend entry points and architecture

| File | Actual role |
|---|---|
| `src/local.js` | Real server start: `connectDB()` then `app.listen(env.PORT)` |
| `src/index.js` | Exports `createApp(express())`; used by tests |
| `src/createApp.js` | Global middleware pipeline and route mounting |
| `src/routes/index.js` | `/api` router: `loadSession` -> `/auth` -> protected router |
| `src/routes/protected.routes.js` | Deny-by-default protected router; applies `requireAuth` |
| `src/config/env.js` | Zod-validated environment object |
| `src/config/db.js` | Cached Mongoose connection plus explicit `createIndexes()` |
| `src/middlewares/errorHandler.js` | Central error envelope |
| `src/utils/respond.js` | Success envelope helper |
| `src/utils/AppError.js` | Application error class |
| `src/services/rateLimit.service.js` | MongoDB-backed rate limiter |
| `src/middlewares/requireRole.js` | Role guard (previously unused) |

Request order in `createApp.js`:

1. `helmet()`
2. `noStore`
3. Global JSON parser, 10 KB, except the exact Startup profile PATCH path
4. `cookieParser()`
5. `/api/health`
6. `/api` -> `csrfGuard` -> `dbReady` -> `routes/index.js`
7. 404 fallback
8. `errorHandler`

Inside `/api`, `loadSession` sets `req.auth`; `/api/auth` remains public;
everything mounted in `protected.routes.js` goes through `requireAuth`.

## 2. Actual Auth helpers and signatures reused

These are the real names and signatures in this repository. They were reused
unchanged.

| Helper | Actual signature / behavior |
|---|---|
| `loadSession` | `async (req, res, next)`; sets `req.auth = { session, user }` or `null` |
| `requireAuth` | `(req, res, next)`; requires verified email + `full` session; sets `req.user` |
| `requireRole` | `(...roles)` returns `(req, res, next)`; reads `req.user.role`; throws `403 FORBIDDEN` |
| `ok` | `(res, data = {}, status = 200)`; emits `{ success: true, data }` |
| `AppError` | `new AppError(status, code, message, details)` |
| `validate` | `(schema) => (req, res, next)`; validates only `req.body` |
| `csrfGuard` | `(req, res, next)`; checks Origin on unsafe methods |
| `consume` | `async (action, rawKey, limit, windowSeconds)` |
| `resetLimit` | `async (action, rawKey)` |
| `getClientIp` | `(req) => string` |
| `connectDB` | `() => Promise<void>`; cached on `globalThis.__sparkupDb` |
| `createSession` | `async (req, res, userId, { type, rememberMe })` |
| `SESSION_COOKIE` | `'su_session'` |

Startup routes are mounted inside the existing protected router. The owner
sub-router applies `requireRole('entrepreneur')`; the public router does not.

`ownerId` is read from `req.user._id`, which is set by the existing
`requireAuth` middleware. It is never read from params, query, or body.

## 3. Differences from the phase text and how they were resolved

### 3.1 No pre-existing central error-code list

The repository had no central error-code registry. Auth controllers construct
`AppError` inline. Phase 0 adds `src/utils/startupErrors.js` with the required
Startup codes and statuses. Existing Auth codes and behavior are untouched.

The phase text says `AppError('STARTUP_CONFLICT', 409)`; the real constructor is
`new AppError(status, code, message, details)`. `startupError(code)` adapts to
the real signature.

### 3.2 Error envelope `details`

The phase example shows `"details": null`. The existing Auth error handler omits
`details` when it is undefined. That existing behavior is preserved for all
routes, including Startup.

### 3.3 CSRF error code compatibility

The existing CSRF guard returns `403 BAD_ORIGIN`. Existing Auth tests assert
that code, so changing it globally would change Auth behavior. The guard still
checks the Origin for every unsafe request.

For routes under `/api/startups/`, a wrong Origin returns `403 CSRF_BLOCKED`,
matching the Phase 0 test requirement. Existing routes, including
`/api/auth/login`, keep `403 BAD_ORIGIN`. The Origin check itself is identical
for both groups.

Multipart is accepted only for those two exact POST paths. Multipart for every
other unsafe request is still rejected with `415 UNSUPPORTED_MEDIA_TYPE`.
Bodyless POST/DELETE requests still follow the existing JSON Content-Type rule.

### 3.4 JSON body limit

The global JSON limit remains 10 KB. `createApp.js` skips the global parser only
for `PATCH /api/startups/me/profile`; that route installs its own 100 KB parser.
No other route gained a larger limit.

### 3.5 Test cleanup

`tests/setup.js` already deletes every collection registered in
`mongoose.connection.collections` before each test. The new `Startup` and
`AnalysisJob` models are registered through `connectDB()`'s `MODELS` list, so
their collections are created and cleaned automatically. No separate cleanup
code was necessary. This is a difference from the literal wording of 0.8.

### 3.6 Startup rate limits

Phase 0 does not define per-endpoint Startup rate-limit values. A provisional
owner-wide limiter is attached only to `/me` routes:
`1000 requests / 15 minutes` per authenticated user, action key
`startup-owner`. It uses the existing MongoDB-backed `consume()` service. It
does not modify the shared `LIMITS` table, so existing rate-limit tests are
unchanged. Later phases should replace this with the specified per-endpoint
limits.

### 3.7 Environment defaults and production mocks

New variables are validated in `src/config/env.js` and documented in
`.env.example`:

- `UPLOAD_DIR` defaults to `./uploads`; it must be non-empty after trimming.
- `AI_PITCHDECK_PROVIDER` is `mock` or `http`.
- `MOCK_AI_SCENARIO` is `normal`, `slow`, `fail`, or `empty`.
- `MATCHING_PROVIDER` is currently only `mock`.
- `DNS_VERIFY_MODE` is `real` or `mock`.
- Durations are positive integers.

In production, mock AI, mock matching, or mock DNS are rejected at boot.

Because `MATCHING_PROVIDER` currently allows only `mock`, a production boot is
intentionally impossible until a real matching provider mode is added. This
follows the phase text, which says mock matching is the only allowed value for
now and mock modes must be rejected in production.

Invalid `AI_PITCHDECK_PROVIDER` prevents boot with the existing names-only
environment error, for example:
`Invalid environment variables: AI_PITCHDECK_PROVIDER`. Values are not printed,
matching the existing secret-safe convention.

### 3.8 Public serializer and Phase 0 placeholders

`src/utils/serializePublicStartup.js` is an explicit whitelist. It never returns
`ownerId`, email addresses, storage keys, pitch-deck bytes, or raw analysis data.
The deck is represented only as `{ available: true, locked: true }`.

Phase 0 creates the router structure but not the full Startup workflow:

- `GET /api/startups/me` returns `{ startup: null }` when no profile exists, and
  a small owner-only summary when one does.
- `PATCH /api/startups/me/profile` is a temporary parser probe only. The real
  profile update belongs to a later phase.
- `GET /api/startups/:slug` returns a minimal published profile using the
  whitelist serializer.
- `GET /api/startups/:slug/logo` is a placeholder until the storage service is
  implemented; it reports `LOGO_NOT_FOUND` because no bytes are streamed yet.

These placeholders must be replaced by the phases that define the corresponding
response shapes and storage behavior.

## 4. Files added in Phase 0

- `src/models/Startup.js`
- `src/models/AnalysisJob.js`
- `src/utils/clock.js`
- `src/utils/revisionUpdate.js`
- `src/utils/startupErrors.js`
- `src/utils/serializePublicStartup.js`
- `src/middlewares/startupOwnerRateLimit.js`
- `src/controllers/startup.controller.js`
- `src/routes/startup.routes.js`
- `src/routes/startupPublic.routes.js`
- `tests/phase0.startup.test.js`
- `docs/startup-notes.md`

## 5. Existing files modified in Phase 0

- `src/config/env.js` — additive Startup environment validation.
- `src/config/db.js` — additive `Startup` and `AnalysisJob` models in `MODELS`.
- `src/createApp.js` — exact-path skip for the profile PATCH JSON parser.
- `src/middlewares/errorHandler.js` — additive Multer error mappings.
- `src/middlewares/csrfGuard.js` — multipart allowance for the two exact upload
  endpoints; Origin validation unchanged.
- `src/routes/protected.routes.js` — mounts the owner and public Startup routers.
- `.env.example` — documents the Startup environment variables.
- `.gitignore` — ignores `uploads/`.
- `vitest.config.js` — test values for the Startup environment variables.
- `package.json` / `package-lock.json` — exact `multer@2.5.0` and
  `pdf-lib@1.17.1`.

No Authentication controller, Auth route, session service, cookie behavior,
role enum, or existing Auth test was changed.

## 6. Database indexes

- `Startup.ownerId` — unique; enforces one Startup per entrepreneur.
- `Startup.slug` — unique partial index on string slugs; multiple drafts can have
  a null slug.
- `AnalysisJob.startupId`, `AnalysisJob.ownerId`, `AnalysisJob.status` — lookup
  indexes.

All indexes are created through the existing `connectDB()` architecture.

## 7. Revision updates

`updateWithRevision(startupId, loadFn, buildFn)`:

1. Calls `loadFn(startupId)` for the latest document.
2. Calls `buildFn(current)` to build the update.
3. Matches `{ _id: startupId, revision }`.
4. Increments `revision` on success.
5. Returns the fresh document.
6. Retries up to three times.
7. Throws `STARTUP_CONFLICT` (409) after three unsuccessful attempts.

`buildFn` must return an update object. Plain field objects are normalized into
`$set`; operator objects are accepted as-is. `buildFn` must not modify
`revision`.

## 8. Baseline verification

Command: `npm test`

Result after Phase 0: 13 test files passed, 281 tests passed.

## 9. Phase 3 file handling

Phase 3 adds the local-disk storage adapter (`src/services/storage`), byte-based
file sniffing, SVG sanitization, the multipart upload middleware, PDF page-count
validation, and the deck/logo owner endpoints.

### Residual risk: CPU-bound PDF parsing

A malicious PDF can still briefly block the event loop because parsing is
CPU-bound. If abuse appears, move PDF parsing into a worker_thread with a
timeout. The in-process semaphore currently limits concurrent parses to two and
releases slots in a `finally` block, but it does not make parsing cancellable.

### Phase 4 integration TODO

Deck upload and deck deletion must call `cancelActiveJob(startupId)` once the
Phase 4 helper exists, with a regression test. Until then the call sites carry
explicit TODO comments in `src/controllers/startupFiles.controller.js`.

## 10. Phase 8 hardening and operations

### Security hardening (verified)

- Protected Startup routes are mounted under `requireAuth` (`src/routes/protected.routes.js`), owner routes additionally require `requireRole('entrepreneur')` (`src/routes/startup.routes.js`), and public profile/logo routes remain available to any verified authenticated role (`src/routes/startupPublic.routes.js`).
- Ownership is derived from `req.user._id`; owner controllers load/update by owner and do not accept client-controlled owner/startup IDs.
- Profile PATCH uses strict Zod schemas (`.strict()` objects) and explicit field registries, so unknown keys, forbidden fields (`status`, `slug`, `deck`, `logo`, `revision`, `ownerId`, etc.), and NoSQL operator payloads are rejected with `422 VALIDATION_ERROR` before DB updates.
- URL fields (`websiteUrl`, `productDemoUrl`, social URLs) use `isSafeHttpUrl` and accept only safe `http/https` URLs; localhost, IP literals, credentials, and unsafe schemes are rejected.
- User-provided text is stored as plain text (no HTML rendering/transform in backend).
- Uploads are stored under configured `UPLOAD_DIR` via the local storage adapter; there is no `express.static` upload serving. Owner deck download remains owner-only; public deck download routes do not exist.
- Public profile serialization uses an explicit whitelist (`toPublicView`) and public tests assert absence of private/internal fields.
- Central error handler returns stable safe envelopes and does not expose stack traces, raw DB/provider internals, or secrets.
- DNS website verification performs TXT lookup only (`dns.resolveTxt`) against the derived `_sparkup-verify.<host>` challenge for the stored normalized website host. It does not make HTTP requests, follow redirects, or fetch the submitted website. `DNS_VERIFY_MODE=mock` is for local demo/tests; real mode is required in production.

### AI mock verification (manual-safe procedure)

Do not use `.env` for temporary test runs. From `server/`, run tests with process env only, for example:

```powershell
$env:MOCK_AI_SCENARIO='slow'; npx vitest run tests/startup/analysis.api.test.js; Remove-Item Env:MOCK_AI_SCENARIO -ErrorAction SilentlyContinue
$env:MOCK_AI_SCENARIO='fail'; npx vitest run tests/startup/analysis.api.test.js; Remove-Item Env:MOCK_AI_SCENARIO -ErrorAction SilentlyContinue
$env:MOCK_AI_SCENARIO='empty'; npx vitest run tests/startup/analysis.api.test.js; Remove-Item Env:MOCK_AI_SCENARIO -ErrorAction SilentlyContinue
```

The automated suite already covers `fail` and `empty` behavior; `slow` is exercised by the mock timeline/progress logic and can be smoke-checked manually with the same env var in an isolated local run.

### Orphan upload cleanup (manual, report-only by default)

Script: `server/scripts/cleanup-uploads.js`

```powershell
# Report only (default, no deletion)
node scripts/cleanup-uploads.js

# Delete orphan files only after reviewing the report
node scripts/cleanup-uploads.js --delete
```

Safety rules:
- Reads `UPLOAD_DIR` and scans only `deck/` and `logo/` files.
- Compares files against Startup `deck.storageKey` and `logo.storageKey` references.
- Prints safe relative keys/counts only; no file contents, secrets, or sensitive metadata.
- Default mode never deletes.
- `--delete` removes only unreferenced orphan files.
- Never scheduled automatically; run manually.

### Real AI integration status (deferred)

Real AI integration is **not implemented** in Phase 8. `services/ai/httpProvider.js` remains a stub and the active provider remains mock/default configured by env validation. The future swap is documented in `server/docs/ai-pitchdeck-contract.md`.

