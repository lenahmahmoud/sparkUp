# SparkUp — Startup API Contract

This document is derived from the implemented backend routes, controllers,
schemas, and serializers. It covers the Startup API under `/api/startups`
(Phases 0–6). It intentionally contains no secrets, cookie values, storage keys,
filesystem paths, or raw private file bytes.

## Conventions

- **Base URL:** `/api`
- **Success envelope:** `{ "success": true, "data": { ... } }`
- **Error envelope:** `{ "success": false, "error": { "code": "...", "message": "...", "details"?: { ... } } }`
- **Authentication:** an HttpOnly session cookie (`su_session`). Cookie values are
  never documented or logged. Every route in this document requires an
  authenticated, email-verified user.
- **Owner routes** additionally require `role: "entrepreneur"`. There is exactly
  one Startup per entrepreneur account (`ownerId` is unique).
- **CSRF:** all `POST`, `PUT`, `PATCH`, and `DELETE` requests require
  `Origin: <CLIENT_URL>`. JSON bodies require `Content-Type: application/json`.
  The two multipart uploads accept `multipart/form-data` with the file in the
  field named `file`. A missing/wrong origin returns `403 CSRF_BLOCKED` on
  Startup routes (`403 BAD_ORIGIN` on Auth routes); a wrong content type returns
  `415 UNSUPPORTED_MEDIA_TYPE`.
- **Roles:** `entrepreneur`, `technical` (developer), `investor`.
- **Timestamps:** ISO-8601 UTC strings.
- **Money:** integer US dollars. **Percentages:** numbers (`14.5` = 14.5%).
- **Rate limits:** per authenticated user, fixed window. Over the limit returns
  `429 RATE_LIMITED` plus `Retry-After`.

| Limit key | Requests | Window | Routes |
|---|---:|---:|---|
| `public-read` | 300 | 60 s | Public profile/logo and plain owner GET reads |
| `profile-action` | 120 | 900 s | setup start/step, skip-ai, analysis cancel/apply, deck/logo delete, verification start |
| `profile-patch` | 600 | 900 s | profile PATCH and profile confirm |
| `deck-upload` | 20 | 3600 s | deck upload |
| `logo-upload` | 20 | 3600 s | logo upload |
| `analysis-start` | 10 | 3600 s | analysis start |
| `analysis-poll` | 120 | 60 s | analysis current |
| `dns-check` | 10 | 3600 s | verification check |
| `publish` | 20 | 3600 s | publish |

## Endpoint table

| Method | Endpoint path | Auth / authorization | Request body | Success response | Possible error codes |
|---|---|---|---|---|---|
| GET | `/api/startups/me` | Verified session; role `entrepreneur`; `public-read` | — | `200 { startup: OwnerView \| null }` | `401 UNAUTHENTICATED`, `403 EMAIL_NOT_VERIFIED`, `403 FORBIDDEN`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/setup/start` | Verified session; role `entrepreneur`; `profile-action` | — (empty JSON body allowed) | `201 { startup: OwnerView }` on first create, `200 { startup: OwnerView }` if it already exists | `401 UNAUTHENTICATED`, `403 EMAIL_NOT_VERIFIED`, `403 FORBIDDEN`, `403 CSRF_BLOCKED`, `415 UNSUPPORTED_MEDIA_TYPE`, `429 RATE_LIMITED` |
| PUT | `/api/startups/me/setup/step` | Verified session; role `entrepreneur`; `profile-action` | `{ "step": "upload" \| "review" \| "complete" \| "preview" }` | `200 { startup: OwnerView }` | `422 VALIDATION_ERROR`, `404 STARTUP_NOT_FOUND`, `409 STARTUP_PUBLISHED`, `409 INVALID_STEP_TRANSITION`, `422 PROFILE_INCOMPLETE`, `409 STARTUP_CONFLICT`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/setup/skip-ai` | Verified session; role `entrepreneur`; `profile-action` | — | `200 { startup: OwnerView }` (step becomes `review`, `setup.aiSkipped: true`) | `404 STARTUP_NOT_FOUND`, `409 STARTUP_PUBLISHED`, `409 INVALID_STEP_TRANSITION`, `409 STARTUP_CONFLICT`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/analysis` | Verified session; role `entrepreneur`; `analysis-start` | — | `202 { startup: OwnerView, analysis: JobView }` for a new job; `200 { startup, analysis }` for the existing active job | `404 STARTUP_NOT_FOUND`, `409 STARTUP_PUBLISHED`, `409 DECK_REQUIRED`, `409 INVALID_STEP_TRANSITION`, `409 STARTUP_CONFLICT`, `503 AI_SERVICE_UNAVAILABLE`, `429 RATE_LIMITED` |
| GET | `/api/startups/me/analysis/current` | Verified session; role `entrepreneur`; `analysis-poll` | — | `200 { analysis: JobView \| null }` | `404 STARTUP_NOT_FOUND`, `409 STARTUP_PUBLISHED`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/analysis/cancel` | Verified session; role `entrepreneur`; `profile-action` | — | `200 { startup: OwnerView }` (step returns to `upload` when an active job existed) | `404 STARTUP_NOT_FOUND`, `409 STARTUP_PUBLISHED`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/analysis/{jobId}/apply` | Verified session; role `entrepreneur`; `profile-action` | — | `200 { startup: OwnerView }` (step becomes `review`) | `404 ANALYSIS_NOT_FOUND`, `409 ANALYSIS_NOT_READY`, `409 ANALYSIS_STALE`, `409 INVALID_STEP_TRANSITION`, `409 STARTUP_PUBLISHED`, `404 STARTUP_NOT_FOUND`, `409 STARTUP_CONFLICT`, `429 RATE_LIMITED` |
| PATCH | `/api/startups/me/profile` | Verified session; role `entrepreneur`; `profile-patch`; 100 KB JSON limit | Partial profile object: `{ "basics"?, "problemSolution"?, "market"?, "businessModel"?, "traction"?, "funding"?, "techTeam"?, "website"?, "links"?, "company"?, "leadership"? }` | `200 { startup: OwnerView }` | `400 INVALID_JSON`, `413 PAYLOAD_TOO_LARGE`, `422 VALIDATION_ERROR`, `404 STARTUP_NOT_FOUND`, `422 PROFILE_INCOMPLETE` (published only), `409 STARTUP_CONFLICT`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/profile/confirm` | Verified session; role `entrepreneur`; `profile-patch` | `{ "fields": ["<aiFieldKey>", ...] }` (1–30 unique AI-trackable keys) | `200 { startup: OwnerView }` (matching `fieldMeta` entries become `confirmed`) | `422 VALIDATION_ERROR`, `404 STARTUP_NOT_FOUND`, `409 STARTUP_CONFLICT`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/website/verification/start` | Verified session; role `entrepreneur`; `profile-action` | — | `200 { startup: OwnerView }` (`domainVerification` is `pending`, reusing an existing same-host challenge) | `404 STARTUP_NOT_FOUND`, `409 DOMAIN_NOT_SET`, `409 STARTUP_CONFLICT`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/website/verification/check` | Verified session; role `entrepreneur`; `dns-check` | — | `200 { startup: OwnerView, verification: { status: "verified" \| "pending" \| "unverified", found: boolean } }` | `404 STARTUP_NOT_FOUND`, `409 VERIFICATION_NOT_PENDING`, `409 DOMAIN_NOT_SET`, `502 DNS_LOOKUP_FAILED`, `429 RATE_LIMITED` |
| GET | `/api/startups/me/preview` | Verified session; role `entrepreneur`; `public-read` | — | `200 { preview: PublicView, requiredMissing: [{ key, group }] }` | `404 STARTUP_NOT_FOUND`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/publish` | Verified session; role `entrepreneur`; `publish` | — | `201 { startup: OwnerView }` on first publish; `200 { startup: OwnerView }` when already published | `404 STARTUP_NOT_FOUND`, `409 INVALID_STEP_TRANSITION`, `422 PROFILE_INCOMPLETE`, `422 VALIDATION_ERROR`, `409 STARTUP_CONFLICT`, `500 INTERNAL_ERROR`, `429 RATE_LIMITED` |
| GET | `/api/startups/me/confirmation` | Verified session; role `entrepreneur`; `public-read` | — | `200 { confirmation: { name, slug, publicPath, publicUrl, publishedAt, profileCompletion: { percent, missing }, matching: { matchedInvestorsCount, discoveryTier, source } } }` | `404 STARTUP_NOT_FOUND`, `409 STARTUP_NOT_PUBLISHED`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/deck` | Verified session; role `entrepreneur`; `deck-upload`; `multipart/form-data` | File field `file`; PDF; max 25 MB; max 100 pages | `201 { startup: OwnerView }` | `401 UNAUTHENTICATED`, `403 EMAIL_NOT_VERIFIED`, `403 FORBIDDEN`, `400 FILE_REQUIRED`, `413 FILE_TOO_LARGE`, `415 FILE_TYPE_INVALID`, `422 PDF_UNREADABLE`, `422 VALIDATION_ERROR`, `409 STARTUP_CONFLICT`, `404 STARTUP_NOT_FOUND`, `429 RATE_LIMITED` |
| DELETE | `/api/startups/me/deck` | Verified session; role `entrepreneur`; `profile-action` | — | `200 { startup: OwnerView }` (idempotent) | `404 STARTUP_NOT_FOUND`, `409 STARTUP_CONFLICT`, `429 RATE_LIMITED` |
| GET | `/api/startups/me/deck/file` | Verified session; role `entrepreneur`; `public-read` | Query `inline=1` for inline PDF, otherwise attachment | `200 application/pdf` bytes | `404 DECK_NOT_FOUND`, `404 STARTUP_NOT_FOUND`, `429 RATE_LIMITED` |
| POST | `/api/startups/me/logo` | Verified session; role `entrepreneur`; `logo-upload`; `multipart/form-data` | File field `file`; PNG, WebP, or safe SVG; max 2 MB | `201 { startup: OwnerView }` | `401 UNAUTHENTICATED`, `403 EMAIL_NOT_VERIFIED`, `403 FORBIDDEN`, `400 FILE_REQUIRED`, `413 FILE_TOO_LARGE`, `415 FILE_TYPE_INVALID`, `422 LOGO_SVG_UNSAFE`, `422 VALIDATION_ERROR`, `409 STARTUP_CONFLICT`, `404 STARTUP_NOT_FOUND`, `429 RATE_LIMITED` |
| DELETE | `/api/startups/me/logo` | Verified session; role `entrepreneur`; `profile-action` | — | `200 { startup: OwnerView }` (idempotent) | `404 STARTUP_NOT_FOUND`, `409 STARTUP_CONFLICT`, `429 RATE_LIMITED` |
| GET | `/api/startups/me/logo` | Verified session; role `entrepreneur`; `public-read` | — | `200` image bytes with the stored MIME type | `404 LOGO_NOT_FOUND`, `404 STARTUP_NOT_FOUND`, `429 RATE_LIMITED` |
| GET | `/api/startups/{slug}` | Verified session; any role; `public-read` | — (path slug: lowercase `[a-z0-9-]`, 1–40 characters) | `200 { startup: PublicView }` | `401 UNAUTHENTICATED`, `403 EMAIL_NOT_VERIFIED`, `404 STARTUP_NOT_FOUND` (unknown, draft, or invalid slug — identical body), `429 RATE_LIMITED` |
| GET | `/api/startups/{slug}/logo` | Verified session; any role; `public-read` | — (path slug: lowercase `[a-z0-9-]`, 1–40 characters) | `200` image bytes with the stored MIME type and security headers | `401 UNAUTHENTICATED`, `403 EMAIL_NOT_VERIFIED`, `404 STARTUP_NOT_FOUND` (unknown/draft/invalid), `404 LOGO_NOT_FOUND` (published without logo), `429 RATE_LIMITED` |

## Request shapes

### Profile PATCH

All keys are optional; at least one group/field must be present. Unknown keys are
rejected (`422 VALIDATION_ERROR`). Every supplied value must match the field
registry.

| Group | Fields |
|---|---|
| `basics` | `name`, `oneLineDescription`, `category`, `targetMarket`, `stage` (`idea`/`mvp`/`launched`) |
| `problemSolution` | `problemStatement`, `proposedSolution`, `uvp`, `competitiveAdvantage` |
| `market` | `targetAudience`, `targetGeography`, `marketSizeSummary`, `revenueModel[]`, `tam`, `sam`, `som`, `marketSource`, `icp` |
| `businessModel` | `pricingModels[]`, `summary`, `avgContractValueUsd`, `grossMarginPercent`, `cacPaybackMonths`, `ltvCacRatio`, `contractTerms` |
| `traction` | `totalRegisteredUsers`, `monthlyActiveUsers`, `mrrUsd`, `momGrowthPercent`, `enterprisePilots`, `pilotsNote`, `netRetentionPercent`, `retentionNote`, `mrrHistory[]` |
| `funding` | `seekingInvestment`, `amountRequestedUsd`, `equityOfferedPercent`, `useOfFunds`, `roundType`, `instrument`, `valuationCapUsd`, `minimumCheckUsd`, `closingDate`, `committedUsd`, `backers`, `previousFunding`, `useOfFundsAllocation[]`, `runwayMonths` |
| `techTeam` | `seekingTechTeam`, `rolesNeeded[]`, `collaborationTypes[]`, `compensationType` |
| `website` | `websiteUrl`, `productDemoUrl` (http/https only) |
| `links` | `linkedinUrl`, `xUrl`, `githubUrl` (http/https only) |
| `company` | `location`, `foundedYear`, `foundedQuarter`, `employeesRange`, `legalEntityType`, `certifications[]`, `founderTitle` |
| `leadership` | `members[]` (`name`, `title`, `background`) |

**Always-required fields before leaving Review / publishing:** `basics.name`,
`basics.oneLineDescription`, `basics.category`, `basics.stage`,
`problemSolution.problemStatement`, `problemSolution.proposedSolution`,
`market.targetAudience`. Additional fields become required when their condition
is true: `funding.amountRequestedUsd` and `funding.equityOfferedPercent` when
`funding.seekingInvestment`; `techTeam.collaborationTypes` and
`techTeam.compensationType` when `techTeam.seekingTechTeam`.

`PATCH /api/startups/me/profile` applies the patch to the freshly loaded document
and validates cross-field rules. On a published Startup, the patch is rejected
with `422 PROFILE_INCOMPLETE` if it would empty an always-required field.

### Setup steps

Writable steps: `upload`, `review`, `complete`, `preview`. Allowed transitions:
`upload → review`; `review → upload or complete`; `complete → review or preview`;
`preview → complete or review`. The `processing` and `confirmation` steps are set
by the analysis and publish flows and are not accepted in the body.

### Profile confirmation

`POST /api/startups/me/profile/confirm` accepts only AI-trackable field keys.
The field must already be filled; empty fields return `422 VALIDATION_ERROR`.
Confirmed entries get `fieldMeta[key] = { state: "confirmed", source: "user",
note: null, sourceRef }`.

### Uploads

- Deck: single `file` field, PDF only, signature-sniffed, unencrypted, at most
  100 pages and 25 MB.
- Logo: single `file` field, PNG/WebP/SVG (SVG is rejected if it contains a
  DOCTYPE, entities, scripts, event handlers, external references, or embedded
  raster images), at most 2 MB.

## Response shapes

### Owner view (`OwnerView`)

Approximately:

```json
{
  "id": "string",
  "status": "draft | published",
  "slug": "string | null",
  "publishedAt": "ISO | null",
  "publicPath": "/startup/<slug> | null",
  "setup": { "currentStep": "upload|processing|review|complete|preview|confirmation", "stepNumber": 1, "aiSkipped": false, "lastSavedAt": "ISO | null" },
  "profile": { "basics": {}, "problemSolution": {}, "market": {}, "businessModel": {}, "traction": {}, "funding": {}, "techTeam": {}, "website": {}, "links": {}, "company": {}, "leadership": {} },
  "fieldMeta": { "<fieldKey>": { "state": "missing|ai_extracted|needs_review|confirmed", "source": "ai|user", "note": "string|null", "sourceRef": "string|null" } },
  "review": { "aiExtractedCount": 0, "needsReviewCount": 0, "missingCount": 0, "lastAnalysis": null },
  "deck": { "fileId": "string", "originalName": "string", "sizeBytes": 0, "pageCount": 0, "uploadedAt": "ISO" } | null,
  "logo": { "fileId": "string", "mimeType": "string", "sizeBytes": 0, "uploadedAt": "ISO", "url": "/api/startups/me/logo?v=<fileId>" } | null,
  "completion": { "percent": 0, "missing": ["..."] },
  "requiredMissing": [{ "key": "name", "group": "basics" }],
  "analysis": JobView | null,
  "ownerDisplay": { "name": "string|null", "title": "string|null" },
  "revision": 0,
  "createdAt": "ISO",
  "updatedAt": "ISO"
}
```

### Job view (`JobView`)

```json
{
  "id": "string | null",
  "status": "queued|processing|completed|failed|cancelled",
  "progress": 0,
  "stages": [{ "key": "reading", "label": "string", "status": "pending|active|done" }],
  "startedAt": "ISO | null",
  "finishedAt": "ISO | null",
  "error": { "code": "string", "message": "string" } | null,
  "summary": { "fieldsExtracted": 0, "fieldsMissing": 0, "fieldsFlagged": 0, "slideCount": 0, "parser": "string" } | null,
  "applied": false
}
```

### Public view (`PublicView`)

Built only by the explicit allowlist serializer. It never contains `ownerId`,
emails, `fieldMeta`, `revision`, `setup`, storage keys, deck file identifiers,
verification records/tokens, `founderTitle`, or raw analysis data.

```json
{
  "slug": "string | null",
  "isOwner": false,
  "publishedAt": "ISO | null",
  "name": "string | null",
  "oneLineDescription": "string | null",
  "category": "string | null",
  "targetMarket": "string | null",
  "stage": "idea|mvp|launched",
  "logoUrl": "string | null",
  "website": { "websiteUrl": "string|null", "productDemoUrl": "string|null", "domainVerified": false },
  "links": { "linkedinUrl": "string|null", "xUrl": "string|null", "githubUrl": "string|null" },
  "problemSolution": { "problemStatement": "string|null", "proposedSolution": "string|null", "uvp": "string|null", "competitiveAdvantage": "string|null" },
  "market": { "targetAudience": "string|null", "targetGeography": "string|null", "marketSizeSummary": "string|null", "revenueModel": [], "tam": null, "sam": null, "som": null, "marketSource": "string|null", "icp": null },
  "businessModel": { "pricingModels": [], "summary": "string|null", "avgContractValueUsd": null, "grossMarginPercent": null, "cacPaybackMonths": null, "ltvCacRatio": null, "contractTerms": "string|null" },
  "traction": null,
  "funding": { "seekingInvestment": false, "amountRequestedUsd": null, "equityOfferedPercent": null, "useOfFunds": "string|null", "roundType": "string|null", "instrument": "string|null", "valuationCapUsd": null, "minimumCheckUsd": null, "closingDate": "string|null", "committedUsd": null, "backers": "string|null", "previousFunding": null, "useOfFundsAllocation": [], "runwayMonths": null },
  "techTeam": { "seekingTechTeam": false, "rolesNeeded": [], "collaborationTypes": [], "compensationType": "string|null" },
  "company": { "location": "string|null", "foundedYear": null, "foundedQuarter": null, "employeesRange": "string|null", "legalEntityType": "string|null", "certifications": [] },
  "leadership": { "members": [] },
  "deck": { "available": true, "pageCount": 0, "locked": true } | null,
  "networkSignals": { "score": 70, "label": "Strong match|Good match|Potential match", "explanation": "string", "sharedNetwork": null, "source": "mock" } | null
}
```

- `traction` is non-null only when `stage === "launched"`.
- `deck` exposes only `available`, `pageCount`, and `locked`; there is no public
  deck download route.
- `domainVerified` is true only when the stored verification is `verified` for
  the current `websiteUrl` host.
- `networkSignals` is `null` for the owner and for `preview: true`; otherwise it
  is deterministic per `(viewerId, startupId)`.
- `logoUrl` is `/api/startups/<slug>/logo?v=<fileId>` for public reads and
  `/api/startups/me/logo?v=<fileId>` for previews.

### Preview

`GET /api/startups/me/preview` returns:

```json
{ "preview": PublicView, "requiredMissing": [{ "key": "name", "group": "basics" }] }
```

Preview and public views use the same serializer. For identical data they are
deep-equal except for the documented parity keys: `slug` (null in a draft
preview), `publishedAt` (null in a draft preview), `isOwner` (true in preview),
`logoUrl` (owner route in preview), and `networkSignals` (null in preview).

### Confirmation

```json
{
  "confirmation": {
    "name": "string",
    "slug": "string",
    "publicPath": "/startup/<slug>",
    "publicUrl": "<CLIENT_URL>/startup/<slug>",
    "publishedAt": "ISO",
    "profileCompletion": { "percent": 0, "missing": ["logo"] },
    "matching": { "matchedInvestorsCount": 12, "discoveryTier": "Standard|Enhanced|Premium", "source": "mock" }
  }
}
```

## Error catalog

| Code | Status | Meaning |
|---|---:|---|
| `UNAUTHENTICATED` | 401 | No usable session |
| `EMAIL_NOT_VERIFIED` | 403 | Authenticated but email is not verified |
| `FORBIDDEN` | 403 | Authenticated but role is not allowed for an owner route |
| `RATE_LIMITED` | 429 | Rate-limit window exhausted; includes `Retry-After` |
| `NOT_FOUND` | 404 | Route does not exist |
| `CSRF_BLOCKED` | 403 | Missing/wrong `Origin` on a mutating Startup route |
| `BAD_ORIGIN` | 403 | Missing/wrong `Origin` on a mutating Auth route |
| `INVALID_JSON` | 400 | Malformed JSON body |
| `PAYLOAD_TOO_LARGE` | 413 | JSON body exceeds the route limit |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | Wrong request content type |
| `VALIDATION_ERROR` | 422 | Zod validation, unknown fields, or cross-field rule failure |
| `STARTUP_NOT_FOUND` | 404 | No owned Startup, or public slug is unknown/draft/invalid |
| `STARTUP_PUBLISHED` | 409 | Operation is not allowed after publishing |
| `STARTUP_NOT_PUBLISHED` | 409 | Confirmation requested for a draft |
| `STARTUP_CONFLICT` | 409 | Concurrent modification; caller may retry |
| `INVALID_STEP_TRANSITION` | 409 | Disallowed setup-step move |
| `PROFILE_INCOMPLETE` | 422 | Required profile fields are missing; `details.missing` lists them |
| `DECK_REQUIRED` | 409 | Analysis/publish requires an uploaded deck |
| `FILE_REQUIRED` | 400 | Multipart request has no `file` field |
| `FILE_TOO_LARGE` | 413 | Upload exceeds the route limit |
| `FILE_TYPE_INVALID` | 415 | Uploaded bytes are not an accepted type |
| `PDF_UNREADABLE` | 422 | PDF cannot be parsed (for example, encrypted) |
| `DECK_NOT_FOUND` | 404 | No deck exists for the owner |
| `LOGO_NOT_FOUND` | 404 | No logo exists, or logo bytes are unavailable |
| `LOGO_SVG_UNSAFE` | 422 | SVG contains disallowed content |
| `VERIFICATION_NOT_PENDING` | 409 | Domain verification was not started or is not pending |
| `DOMAIN_NOT_SET` | 409 | Website URL is missing or its host changed |
| `DNS_LOOKUP_FAILED` | 502 | DNS lookup failed or timed out |
| `ANALYSIS_NOT_FOUND` | 404 | Job id is invalid, unknown, or not owned |
| `ANALYSIS_NOT_READY` | 409 | Job has not completed |
| `ANALYSIS_STALE` | 409 | Job does not match the current deck |
| `AI_SERVICE_UNAVAILABLE` | 503 | AI provider or deck read failed |
| `AI_TIMEOUT` | job error | Analysis exceeded `AI_JOB_TIMEOUT_MS` |
| `INTERNAL_ERROR` | 500 | Unexpected server error (safe message only) |
