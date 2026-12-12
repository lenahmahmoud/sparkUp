# SparkUp — Investor API Contract

This document is derived from the implemented Investor backend routes,
controllers, Zod schemas, serializers, rate limits, and option constants. It
covers every Investor endpoint in A12. It contains no secrets, cookie values,
storage paths, or private user data.

## Conventions

- **Base URL:** `/api`
- **Success envelope:** `{ "success": true, "data": { ... } }`
- **Error envelope:** `{ "success": false, "error": { "code": "...", "message": "...", "details"?: { ... } } }`
- **Authentication:** an HttpOnly session cookie (`su_session`). Every Investor
  route requires an authenticated, email-verified user.
- **Roles:** `investor`, `entrepreneur`, `technical` (the developer role).
- **Owner routes** require `role: "investor"` and live under
  `/api/investors/me`.
- **Public route** accepts any authenticated, email-verified role and lives at
  `/api/investors/:slug`.
- **Router order:** the `/api/investors/me` router is mounted before the public
  `/api/investors/:slug` router. `me` is reserved and is never treated as a slug.
- **CSRF:** every `POST`, `PUT`, `PATCH`, and `DELETE` requires
  `Origin: <CLIENT_URL>` and `Content-Type: application/json`. Investor routes
  are not Startup routes, so a missing/wrong Origin returns
  `403 BAD_ORIGIN`; a missing/wrong content type returns
  `415 UNSUPPORTED_MEDIA_TYPE`.
- **JSON limit:** the global `10kb` JSON parser applies. Per-section PATCHes are
  intended. Malformed JSON returns `400 INVALID_JSON`; an oversized body returns
  `413 PAYLOAD_TOO_LARGE`.
- **Timestamps:** ISO-8601 UTC strings.
- **Money:** integer US dollars. **Percentages:** numbers (`14.5` = 14.5%).
- **Rate limits:** per authenticated user, fixed window. Over the limit returns
  `429 RATE_LIMITED` plus `Retry-After`.

| Limit key | Requests | Window | Routes |
|---|---:|---:|---|
| `investor-read` | 300 | 60 s | `GET /me`, insights, preview, confirmation, public profile |
| `investor-action` | 120 | 900 s | setup start/step, investment add/edit/delete, visibility |
| `investor-patch` | 600 | 900 s | profile PATCH |
| `investor-publish` | 20 | 3600 s | publish |

### Common errors

Every route can return the authentication and transport errors below. Domain
errors are listed per endpoint.

| Code | Status | Meaning |
|---|---:|---|
| `UNAUTHENTICATED` | 401 | No usable session, or the session is not a full session |
| `EMAIL_NOT_VERIFIED` | 403 | Authenticated but the email is not verified |
| `FORBIDDEN` | 403 | Authenticated but not allowed on an owner route |
| `BAD_ORIGIN` | 403 | Missing/wrong Origin on an Investor mutating route |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | Mutating request is not JSON |
| `INVALID_JSON` | 400 | Malformed JSON body |
| `PAYLOAD_TOO_LARGE` | 413 | JSON body exceeds 10 KB |
| `RATE_LIMITED` | 429 | Rate-limit window exhausted; includes `Retry-After` |
| `NOT_FOUND` | 404 | Route does not exist |
| `INTERNAL_ERROR` | 500 | Unexpected server error; safe message only |

## Endpoint table

| Method | Path | Auth / authorization / rate | Request | Success | Domain errors |
|---|---|---|---|---|---|
| GET | `/api/investors/me` | Verified session; `investor`; `investor-read` | — | `200 { investor: OwnerView \| null }` | — |
| POST | `/api/investors/me/setup/start` | Verified session; `investor`; `investor-action` | No body / `{}` | `201 { investor: OwnerView }` on first create; `200 { investor: OwnerView }` if it already exists | — |
| PUT | `/api/investors/me/setup/step` | Verified session; `investor`; `investor-action` | `{ "step": "overview" \| "ticket" \| "preferences" \| "geographic" \| "investments" \| "links" \| "review" }` | `200 { investor: OwnerView }` | `404 INVESTOR_NOT_FOUND`, `409 INVESTOR_PUBLISHED`, `409 INVALID_STEP_TRANSITION`, `422 PROFILE_INCOMPLETE`, `422 VALIDATION_ERROR`, `409 INVESTOR_CONFLICT` |
| PATCH | `/api/investors/me/profile` | Verified session; `investor`; `investor-patch` | Partial profile: one or more `{ group: { field: value } }` groups | `200 { investor: OwnerView }` | `404 INVESTOR_NOT_FOUND`, `422 VALIDATION_ERROR`, `422 PROFILE_INCOMPLETE` (published only), `409 INVESTOR_CONFLICT` |
| GET | `/api/investors/me/insights` | Verified session; `investor`; `investor-read` | — | `200 { insights: InsightsView }` | `404 INVESTOR_NOT_FOUND` |
| POST | `/api/investors/me/investments` | Verified session; `investor`; `investor-action` | Investment body | `201 { investor: OwnerView, investmentId: "uuid" }` | `404 INVESTOR_NOT_FOUND`, `422 VALIDATION_ERROR`, `409 INVESTMENT_DUPLICATE`, `409 INVESTMENT_LIMIT_REACHED`, `409 INVESTOR_CONFLICT` |
| PUT | `/api/investors/me/investments/:investmentId` | Verified session; `investor`; `investor-action` | Investment body; `investmentId` is a UUID | `200 { investor: OwnerView }` | `404 INVESTOR_NOT_FOUND`, `404 INVESTMENT_NOT_FOUND`, `422 VALIDATION_ERROR`, `409 INVESTMENT_DUPLICATE`, `409 INVESTOR_CONFLICT` |
| DELETE | `/api/investors/me/investments/:investmentId` | Verified session; `investor`; `investor-action` | No body; `investmentId` is a UUID | `200 { investor: OwnerView }` | `404 INVESTOR_NOT_FOUND`, `404 INVESTMENT_NOT_FOUND`, `409 INVESTOR_CONFLICT` |
| GET | `/api/investors/me/preview` | Verified session; `investor`; `investor-read` | — | `200 { preview: PublicView, requiredMissing: RequiredMissing[] }` | `404 INVESTOR_NOT_FOUND` |
| POST | `/api/investors/me/publish` | Verified session; `investor`; `investor-publish` | `{ "consent": true }` | `201 { investor: OwnerView }` on first publish; `200 { investor: OwnerView }` if already published | `404 INVESTOR_NOT_FOUND`, `422 CONSENT_REQUIRED`, `409 INVALID_STEP_TRANSITION`, `422 PROFILE_INCOMPLETE`, `422 VALIDATION_ERROR`, `409 INVESTOR_CONFLICT`, `500 INTERNAL_ERROR` |
| GET | `/api/investors/me/confirmation` | Verified session; `investor`; `investor-read` | — | `200 { confirmation: ConfirmationView }` | `404 INVESTOR_NOT_FOUND`, `409 INVESTOR_NOT_PUBLISHED` |
| PATCH | `/api/investors/me/visibility` | Verified session; `investor`; `investor-action` | `{ "discoverable": boolean }` | `200 { investor: OwnerView }` | `404 INVESTOR_NOT_FOUND`, `409 INVESTOR_NOT_PUBLISHED`, `422 VALIDATION_ERROR`, `409 INVESTOR_CONFLICT` |
| GET | `/api/investors/:slug` | Verified session; any role; `investor-read` | Path slug: lowercase `[a-z0-9-]`, 1–40 characters | `200 { investor: PublicView }` | `404 INVESTOR_NOT_FOUND` for invalid, unknown, draft, or hidden profiles (identical body to non-owners) |

### Path parameter: `slug`

The public route accepts only lowercase letters, digits, and hyphens, with a
length of 1–40. Uppercase, invalid, and over-long values return the same
`404 INVESTOR_NOT_FOUND` body as an unknown slug; they do not reveal the
validation rules. Unknown, draft, and hidden profiles also return that same
body. The owner of a hidden profile can still read it.

## Owner request shapes

### Setup step

`PUT /api/investors/me/setup/step` accepts exactly:

```json
{ "step": "ticket" }
```

Writable step values are `overview`, `ticket`, `preferences`, `geographic`,
`investments`, `links`, and `review`. `published` is not accepted. Forward
moves validate the required fields of earlier steps and cross-field rules.
Backward moves are always allowed. Repeating the current step is a no-op.

### Profile PATCH

`PATCH /api/investors/me/profile` is strict and requires at least one group or
field. All fields are optional; unknown groups, unknown fields, `$` keys, and
dotted keys are rejected with `422 VALIDATION_ERROR`.

| Group | Field | Type / rules |
|---|---|---|
| `identity` | `classification` | `individual`, `angel`, `investment_professional`, `vc_firm`, or `other_organization`; required |
| `identity` | `professionalTitle` | String, 2–80 characters; optional |
| `identity` | `location` | String, 2–100 characters; required |
| `identity` | `bio` | String, 1–500 characters; optional |
| `organization` | `firmName` | String, 2–100 characters; required for `vc_firm` and `other_organization` |
| `organization` | `representativeName` | String, 2–80 characters; optional |
| `organization` | `representativeTitle` | String, 2–80 characters; required for `vc_firm` and `other_organization` |
| `organization` | `bio` | String, 1–500 characters; optional |
| `ticket` | `currency` | Only `USD`; defaults to `USD` |
| `ticket` | `minCheckUsd` | Integer USD, 1–10,000,000,000; required |
| `ticket` | `maxCheckUsd` | Integer USD, 1–10,000,000,000; required; must be ≥ `minCheckUsd` |
| `ticket` | `followOnInvestments` | Boolean; defaults to `false` |
| `ticket` | `annualDeploymentTarget` | Only `3-5`; optional |
| `preferences` | `stages` | Array of `idea`, `mvp`, `pre_seed`, `seed`, `series_a`, `series_b_plus`; max 6; unique; at least one required |
| `preferences` | `sectors` | Array of preset sector keys; max 10; unique; at least one preset or custom sector required |
| `preferences` | `customSectors` | Array of strings, 2–40 characters; max 5; case-insensitive unique; cannot duplicate a preset key/label |
| `preferences` | `keywords` | Array of strings, 2–40 characters; max 10; case-insensitive unique |
| `geographic` | `scope` | `local`, `regional`, or `global`; required |
| `geographic` | `countries` | Array of ISO 3166-1 alpha-2 codes or `EU`; max 30; unique; required when scope is `local` or `regional` |
| `links` | `linkedinUrl` | `http(s)` URL on `linkedin.com`; optional |
| `links` | `personalWebsiteUrl` | `http(s)` URL; optional |
| `links` | `companyWebsiteUrl` | `http(s)` URL; required for `vc_firm` and `other_organization` |
| `links` | `xUrl` | `http(s)` URL on `x.com` or `twitter.com`; optional |
| `track` | `noPreviousInvestments` | Boolean; cannot be `true` while investments exist |

Published profiles remain editable, but a PATCH that would empty a required
field returns `422 PROFILE_INCOMPLETE`. `organization` is optional for
`individual`, `angel`, and `investment_professional`.

### Investment body

`POST /api/investors/me/investments` and
`PUT /api/investors/me/investments/:investmentId` accept the same strict body.
PUT replaces all editable fields and preserves the existing `id` and
`createdAt`.

| Field | Type / rules |
|---|---|
| `companyName` | String, 2–80 characters; required |
| `websiteUrl` | `http(s)` URL or `null`; defaults to `null` |
| `stage` | `idea`, `mvp`, `pre_seed`, `seed`, `series_a`, or `series_b_plus`; required |
| `investedYear` | Integer from 1990 through the current UTC year; required |
| `sectors` | Array of 1–3 strings, each 2–40 characters; case-insensitive unique |
| `description` | String, 1–240 characters, or `null`; defaults to `null` |
| `roles` | Array of `angel`, `co_investor`, `syndicate_lead`, `follow_on_participant`, `board_advisor`; max 5; unique; defaults to `[]` |
| `status` | `active`, `upround`, `exited`, or `written_off`; defaults to `active` |
| `statusNote` | String, 1–40 characters, or `null`; defaults to `null` |

Rules:

- Maximum 50 investments per investor.
- Duplicate detection is case/space-insensitive `companyName` plus the same
  `investedYear`; a duplicate returns `409 INVESTMENT_DUPLICATE` with
  `details.investmentId`.
- Adding an investment clears `profile.track.noPreviousInvestments`.
- Deleting an investment does not set `noPreviousInvestments` back to `true`.
- Owner and public investment lists are sorted by `investedYear` newest first,
  then by the order added.
- The amount invested is not collected or stored.

### Publish

`POST /api/investors/me/publish` accepts exactly:

```json
{ "consent": true }
```

- Missing body, `{}`, or `{ "consent": false }` returns `422 CONSENT_REQUIRED`.
- A non-boolean consent value or any extra key returns `422 VALIDATION_ERROR`.
- The profile must be at the `review` step.
- Required fields must be complete.
- Publishing is idempotent: an already-published profile returns `200` with the
  current owner view.
- The slug is generated once from the organization `firmName` for organization
  types, otherwise from the account `fullName`. It never changes afterwards.
- `consentAcceptedAt` is stored internally and is never returned.

### Visibility

`PATCH /api/investors/me/visibility` accepts exactly:

```json
{ "discoverable": false }
```

The profile must be published. The operation is idempotent. Hiding a profile
makes the public route return `404 INVESTOR_NOT_FOUND` to everyone except the
owner. The owner's matching summary then reports `dealflowActive: false` and
`matchedStartupsCount: 0`.

## Response shapes

### Owner view (`OwnerView`)

Every key is present; nullable values are `null`, arrays are `[]`, and booleans
are `false` rather than omitted.

```json
{
  "id": "string",
  "status": "draft | published",
  "slug": "string | null",
  "publishedAt": "ISO | null",
  "publicPath": "/investor/<slug> | null",
  "discoverable": true,
  "setup": {
    "currentStep": "overview|ticket|preferences|geographic|investments|links|review|published",
    "stepNumber": 1,
    "furthestStep": "overview|ticket|preferences|geographic|investments|links|review|published",
    "furthestStepNumber": 1,
    "lastSavedAt": "ISO | null"
  },
  "account": { "fullName": "string | null" },
  "profile": {
    "identity": { "classification": null, "professionalTitle": null, "location": null, "bio": null },
    "organization": { "firmName": null, "representativeName": null, "representativeTitle": null, "bio": null },
    "ticket": { "currency": "USD", "minCheckUsd": null, "maxCheckUsd": null, "followOnInvestments": false, "annualDeploymentTarget": null },
    "preferences": { "stages": [], "sectors": [], "customSectors": [], "keywords": [] },
    "geographic": { "scope": null, "countries": [] },
    "links": { "linkedinUrl": null, "personalWebsiteUrl": null, "companyWebsiteUrl": null, "xUrl": null },
    "track": { "noPreviousInvestments": false }
  },
  "investments": [ "investment object (owner)" ],
  "trackRecord": { "count": 0, "exits": 0, "fastTrackEligible": false },
  "derived": {
    "classificationLabel": "string | null",
    "orgSectionActive": false,
    "sweetSpotUsd": null,
    "stageLabels": [],
    "sectorLabels": [],
    "countries": [{ "code": "US", "name": "United States" }]
  },
  "readiness": {
    "percent": 0,
    "missing": ["classification"],
    "essentialComplete": false
  },
  "requiredMissing": [{ "key": "identity.location", "step": "overview", "message": "Required" }],
  "matching": null,
  "revision": 0,
  "createdAt": "ISO",
  "updatedAt": "ISO"
}
```

`matching` is `null` while draft. Once published it is:

```json
{
  "dealflowActive": true,
  "matchedStartupsCount": 18,
  "source": "mock"
}
```

`derived.stageLabels` lists all selected stages in registry order. `derived.sectorLabels` lists all selected preset sectors in registry order followed by the custom sectors in saved order. `readiness.missing` is a list of readiness item ids. `requiredMissing` contains `{ key, step, message }` entries.

### Owner investment object

```json
{
  "id": "uuid",
  "companyName": "PulseMetrics AI",
  "websiteUrl": "https://example.com | null",
  "stage": "seed",
  "investedYear": 2025,
  "sectors": ["B2B SaaS", "FinTech"],
  "description": "string | null",
  "roles": ["angel", "follow_on_participant"],
  "status": "active | upround | exited | written_off",
  "statusNote": "string | null",
  "createdAt": "ISO"
}
```

### Public view (`PublicView`)

The public serializer is an explicit allowlist. It never includes `ownerId`, a
user id, email, `consentAcceptedAt`, `revision`, `setup`, `status`,
`discoverable`, `createdAt` on investments, `fastTrackEligible`, `readiness`, or
`requiredMissing`.

```json
{
  "slug": "string | null",
  "isOwner": false,
  "publishedAt": "ISO | null",
  "displayName": "string | null",
  "fullName": "string | null",
  "classification": "angel | ... | null",
  "classificationLabel": "string | null",
  "professionalTitle": "string | null",
  "location": "string | null",
  "bio": "string | null",
  "organization": null,
  "ticket": {
    "currency": "USD",
    "minCheckUsd": null,
    "maxCheckUsd": null,
    "sweetSpotUsd": null,
    "followOnInvestments": false,
    "annualDeploymentTarget": null
  },
  "preferences": {
    "stages": [{ "key": "seed", "label": "Seed" }],
    "sectors": [{ "key": "fintech", "label": "FinTech" }, { "key": null, "label": "Custom sector" }],
    "keywords": []
  },
  "geographic": {
    "scope": null,
    "scopeLabel": null,
    "countries": [{ "code": "US", "name": "United States" }]
  },
  "links": {
    "linkedinUrl": null,
    "personalWebsiteUrl": null,
    "companyWebsiteUrl": null,
    "xUrl": null
  },
  "investments": [ "public investment object" ],
  "trackRecord": {
    "count": 0,
    "exits": 0,
    "noPreviousInvestments": false
  },
  "networkSignals": null
}
```

`organization` is `null` for an individual/angel without a filled `firmName`.
It is present with the four organization fields for organization types or when
`firmName` is filled. `displayName` is the organization `firmName` for
organization types, otherwise the account `fullName`.

The public investment object is:

```json
{
  "id": "uuid",
  "companyName": "string",
  "websiteUrl": "string | null",
  "stage": "string | null",
  "investedYear": 2025,
  "sectors": [],
  "description": "string | null",
  "roles": [],
  "status": "string | null",
  "statusNote": "string | null"
}
```

Public investments are sorted newest `investedYear` first and never expose
`createdAt`.

`networkSignals` is `null` for the owner and for previews. For a non-owner it is
a deterministic mock:

```json
{
  "score": 95,
  "label": "Strong match",
  "breakdown": { "sectorCohesion": 98, "stageCheckFit": 92 },
  "explanation": "Based on sector, stage and ticket-size overlap.",
  "source": "mock"
}
```

### Preview

`GET /api/investors/me/preview` returns:

```json
{
  "preview": "PublicView",
  "requiredMissing": [{ "key": "identity.location", "step": "overview", "message": "Required" }]
}
```

Preview works for drafts and published profiles. Preview and public view use the
same serializer. For the same published data they are deep-equal except
`isOwner` (true in preview) and `networkSignals` (null in preview). For a draft,
`slug` and `publishedAt` are also null.

### Insights

`GET /api/investors/me/insights` returns deterministic mock data:

```json
{
  "insights": {
    "ticket": {
      "medianCheckUsd": 50000,
      "activeDealsMatching": 142,
      "sweetSpotUsd": 50000
    },
    "preferences": {
      "upcomingAllocations": 14,
      "compatibilityPercent": 94
    },
    "geographic": {
      "globalPipelinePercent": 78,
      "qualifiedDeals": 3420,
      "corridors": 38
    },
    "source": "mock"
  }
}
```

Ranges: `activeDealsMatching` 40–189, `upcomingAllocations` 5–24,
`compatibilityPercent` 80–99. `sweetSpotUsd` is the mock platform median
`$50,000` clamped between the configured minimum and maximum. The numbers are
mock and do not react to the selected ticket/stages.

### Confirmation

`GET /api/investors/me/confirmation` is published-only and returns:

```json
{
  "confirmation": {
    "displayName": "string",
    "classificationLabel": "string",
    "slug": "string",
    "publicPath": "/investor/<slug>",
    "publicUrl": "<CLIENT_URL>/investor/<slug>",
    "publishedAt": "ISO | null",
    "summary": {
      "currency": "USD",
      "minCheckUsd": 25000,
      "maxCheckUsd": 100000,
      "stageLabels": ["Pre-Seed", "Seed"],
      "sectorLabels": ["AI & Machine Learning", "FinTech", "SaaS"]
    },
    "matching": {
      "dealflowActive": true,
      "matchedStartupsCount": 18,
      "source": "mock"
    }
  }
}
```

`stageLabels` contains all selected stages in registry order. `sectorLabels`
contains the first three selected labels: preset sectors in registry order, then
custom sectors.

## Option lists

The frontend uses these static constants. There is no options/meta endpoint
(D10).

### Classifications

| Value | Label | Organization fields required |
|---|---|---|
| `individual` | Individual Investor | No |
| `angel` | Angel Investor | No |
| `investment_professional` | Investment Professional | No |
| `vc_firm` | Venture Capital Firm | Yes |
| `other_organization` | Other Investment Organization | Yes |

Organization-required fields are `organization.firmName`,
`organization.representativeTitle`, and `links.companyWebsiteUrl`.

### Currencies

| Value |
|---|
| `USD` |

### Deployment targets

| Value |
|---|
| `3-5` |

### Stages

| Value | Label |
|---|---|
| `idea` | Idea |
| `mvp` | MVP |
| `pre_seed` | Pre-Seed |
| `seed` | Seed |
| `series_a` | Series A |
| `series_b_plus` | Series B and Beyond |

### Sectors

| Value | Label |
|---|---|
| `ai_ml` | AI & Machine Learning |
| `fintech` | FinTech |
| `saas` | SaaS |
| `healthtech` | HealthTech |
| `edtech` | EdTech |
| `ecommerce` | E-commerce |
| `cybersecurity` | Cybersecurity |
| `climatetech` | ClimateTech |
| `consumer_products` | Consumer Products |
| `developer_tools` | Developer Tools |

Custom sectors are stored as free-text labels and appear in the public view with
`key: null`.

### Geographic scopes

| Value | Label |
|---|---|
| `local` | Local / Domestic |
| `regional` | Regional |
| `global` | Global / Borderless |

### Investment roles

`angel`, `co_investor`, `syndicate_lead`, `follow_on_participant`, `board_advisor`

### Investment statuses

`active`, `upround`, `exited`, `written_off`

### Country codes

The supported country set is the 249 officially assigned ISO 3166-1 alpha-2
codes plus `EU` (European Union), for 250 total.

| Code | Name |
|---|---|
| `AD` | Andorra |
| `AE` | United Arab Emirates |
| `AF` | Afghanistan |
| `AG` | Antigua & Barbuda |
| `AI` | Anguilla |
| `AL` | Albania |
| `AM` | Armenia |
| `AO` | Angola |
| `AQ` | Antarctica |
| `AR` | Argentina |
| `AS` | American Samoa |
| `AT` | Austria |
| `AU` | Australia |
| `AW` | Aruba |
| `AX` | Åland Islands |
| `AZ` | Azerbaijan |
| `BA` | Bosnia & Herzegovina |
| `BB` | Barbados |
| `BD` | Bangladesh |
| `BE` | Belgium |
| `BF` | Burkina Faso |
| `BG` | Bulgaria |
| `BH` | Bahrain |
| `BI` | Burundi |
| `BJ` | Benin |
| `BL` | St. Barthélemy |
| `BM` | Bermuda |
| `BN` | Brunei |
| `BO` | Bolivia |
| `BQ` | Caribbean Netherlands |
| `BR` | Brazil |
| `BS` | Bahamas |
| `BT` | Bhutan |
| `BV` | Bouvet Island |
| `BW` | Botswana |
| `BY` | Belarus |
| `BZ` | Belize |
| `CA` | Canada |
| `CC` | Cocos (Keeling) Islands |
| `CD` | Congo - Kinshasa |
| `CF` | Central African Republic |
| `CG` | Congo - Brazzaville |
| `CH` | Switzerland |
| `CI` | Côte d’Ivoire |
| `CK` | Cook Islands |
| `CL` | Chile |
| `CM` | Cameroon |
| `CN` | China |
| `CO` | Colombia |
| `CR` | Costa Rica |
| `CU` | Cuba |
| `CV` | Cape Verde |
| `CW` | Curaçao |
| `CX` | Christmas Island |
| `CY` | Cyprus |
| `CZ` | Czechia |
| `DE` | Germany |
| `DJ` | Djibouti |
| `DK` | Denmark |
| `DM` | Dominica |
| `DO` | Dominican Republic |
| `DZ` | Algeria |
| `EC` | Ecuador |
| `EE` | Estonia |
| `EG` | Egypt |
| `EH` | Western Sahara |
| `ER` | Eritrea |
| `ES` | Spain |
| `ET` | Ethiopia |
| `EU` | European Union |
| `FI` | Finland |
| `FJ` | Fiji |
| `FK` | Falkland Islands |
| `FM` | Micronesia |
| `FO` | Faroe Islands |
| `FR` | France |
| `GA` | Gabon |
| `GB` | United Kingdom |
| `GD` | Grenada |
| `GE` | Georgia |
| `GF` | French Guiana |
| `GG` | Guernsey |
| `GH` | Ghana |
| `GI` | Gibraltar |
| `GL` | Greenland |
| `GM` | Gambia |
| `GN` | Guinea |
| `GP` | Guadeloupe |
| `GQ` | Equatorial Guinea |
| `GR` | Greece |
| `GS` | South Georgia & South Sandwich Islands |
| `GT` | Guatemala |
| `GU` | Guam |
| `GW` | Guinea-Bissau |
| `GY` | Guyana |
| `HK` | Hong Kong SAR China |
| `HM` | Heard & McDonald Islands |
| `HN` | Honduras |
| `HR` | Croatia |
| `HT` | Haiti |
| `HU` | Hungary |
| `ID` | Indonesia |
| `IE` | Ireland |
| `IL` | Israel |
| `IM` | Isle of Man |
| `IN` | India |
| `IO` | British Indian Ocean Territory |
| `IQ` | Iraq |
| `IR` | Iran |
| `IS` | Iceland |
| `IT` | Italy |
| `JE` | Jersey |
| `JM` | Jamaica |
| `JO` | Jordan |
| `JP` | Japan |
| `KE` | Kenya |
| `KG` | Kyrgyzstan |
| `KH` | Cambodia |
| `KI` | Kiribati |
| `KM` | Comoros |
| `KN` | St. Kitts & Nevis |
| `KP` | North Korea |
| `KR` | South Korea |
| `KW` | Kuwait |
| `KY` | Cayman Islands |
| `KZ` | Kazakhstan |
| `LA` | Laos |
| `LB` | Lebanon |
| `LC` | St. Lucia |
| `LI` | Liechtenstein |
| `LK` | Sri Lanka |
| `LR` | Liberia |
| `LS` | Lesotho |
| `LT` | Lithuania |
| `LU` | Luxembourg |
| `LV` | Latvia |
| `LY` | Libya |
| `MA` | Morocco |
| `MC` | Monaco |
| `MD` | Moldova |
| `ME` | Montenegro |
| `MF` | St. Martin |
| `MG` | Madagascar |
| `MH` | Marshall Islands |
| `MK` | North Macedonia |
| `ML` | Mali |
| `MM` | Myanmar (Burma) |
| `MN` | Mongolia |
| `MO` | Macao SAR China |
| `MP` | Northern Mariana Islands |
| `MQ` | Martinique |
| `MR` | Mauritania |
| `MS` | Montserrat |
| `MT` | Malta |
| `MU` | Mauritius |
| `MV` | Maldives |
| `MW` | Malawi |
| `MX` | Mexico |
| `MY` | Malaysia |
| `MZ` | Mozambique |
| `NA` | Namibia |
| `NC` | New Caledonia |
| `NE` | Niger |
| `NF` | Norfolk Island |
| `NG` | Nigeria |
| `NI` | Nicaragua |
| `NL` | Netherlands |
| `NO` | Norway |
| `NP` | Nepal |
| `NR` | Nauru |
| `NU` | Niue |
| `NZ` | New Zealand |
| `OM` | Oman |
| `PA` | Panama |
| `PE` | Peru |
| `PF` | French Polynesia |
| `PG` | Papua New Guinea |
| `PH` | Philippines |
| `PK` | Pakistan |
| `PL` | Poland |
| `PM` | St. Pierre & Miquelon |
| `PN` | Pitcairn Islands |
| `PR` | Puerto Rico |
| `PS` | Palestinian Territories |
| `PT` | Portugal |
| `PW` | Palau |
| `PY` | Paraguay |
| `QA` | Qatar |
| `RE` | Réunion |
| `RO` | Romania |
| `RS` | Serbia |
| `RU` | Russia |
| `RW` | Rwanda |
| `SA` | Saudi Arabia |
| `SB` | Solomon Islands |
| `SC` | Seychelles |
| `SD` | Sudan |
| `SE` | Sweden |
| `SG` | Singapore |
| `SH` | St. Helena |
| `SI` | Slovenia |
| `SJ` | Svalbard & Jan Mayen |
| `SK` | Slovakia |
| `SL` | Sierra Leone |
| `SM` | San Marino |
| `SN` | Senegal |
| `SO` | Somalia |
| `SR` | Suriname |
| `SS` | South Sudan |
| `ST` | São Tomé & Príncipe |
| `SV` | El Salvador |
| `SX` | Sint Maarten |
| `SY` | Syria |
| `SZ` | Eswatini |
| `TC` | Turks & Caicos Islands |
| `TD` | Chad |
| `TF` | French Southern Territories |
| `TG` | Togo |
| `TH` | Thailand |
| `TJ` | Tajikistan |
| `TK` | Tokelau |
| `TL` | Timor-Leste |
| `TM` | Turkmenistan |
| `TN` | Tunisia |
| `TO` | Tonga |
| `TR` | Türkiye |
| `TT` | Trinidad & Tobago |
| `TV` | Tuvalu |
| `TW` | Taiwan |
| `TZ` | Tanzania |
| `UA` | Ukraine |
| `UG` | Uganda |
| `UM` | U.S. Outlying Islands |
| `US` | United States |
| `UY` | Uruguay |
| `UZ` | Uzbekistan |
| `VA` | Vatican City |
| `VC` | St. Vincent & Grenadines |
| `VE` | Venezuela |
| `VG` | British Virgin Islands |
| `VI` | U.S. Virgin Islands |
| `VN` | Vietnam |
| `VU` | Vanuatu |
| `WF` | Wallis & Futuna |
| `WS` | Samoa |
| `YE` | Yemen |
| `YT` | Mayotte |
| `ZA` | South Africa |
| `ZM` | Zambia |
| `ZW` | Zimbabwe |
