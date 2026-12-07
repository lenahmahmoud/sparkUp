# Pitch Deck Analysis - provisional contract (v0.1, proposed by the backend, open to change)

The SparkUp backend submits an uploaded pitch deck (PDF) and expects structured startup fields back. All values are untrusted; the backend validates every field.

**Status:** provisional contract only. No real AI provider is implemented in Phase 8. The current backend uses the mock provider (`AI_PITCHDECK_PROVIDER=mock`). Real HTTP integration is deferred until the AI team delivers a service that matches this contract.

## Endpoint (proposed)

`POST {AI_BASE_URL}/v1/pitch-deck/analyses`

Content type: `multipart/form-data`

- `file`: the PDF
- `externalId`: backend job ID (string)

Expected response:

`202`

`{ "analysisId": "string" }`

## Polling (proposed)

`GET {AI_BASE_URL}/v1/pitch-deck/analyses/{analysisId}`

Expected response:

`200`

- `status`: `"queued" | "processing" | "completed" | "failed"`
- `progress`: number from 0 to 100
- `stages` (optional): array of `{ key, status }`
  - `key`: `"reading" | "extracting_basics" | "organizing_market" | "preparing_fields"`
  - `status`: `"pending" | "active" | "done"`
  - Backend may derive stages if omitted.
- `result`: present only when completed:
  - `meta.slideCount`: number
  - `meta.parser`: string
  - `fields`: object keyed by supported field keys
  - Each field may contain:
    - `value`: typed value
    - `confidence`: optional number from 0 to 1
    - `sourceRef`: optional string such as `"Slide 4"`
    - `flag`: optional `{ type: "needs_review", note: "short text" }`
- `error`: present only when failed:
  - `code`: string
  - `message`: string

## Cancellation (proposed)

`DELETE {AI_BASE_URL}/v1/pitch-deck/analyses/{analysisId}`

Best-effort cancellation. Expected response: `204`.

## Service authentication and timeouts

- Service-to-service authentication: shared secret header, to be agreed with the AI team.
- Backend timeout: 120 seconds.
- Exact header name and secret delivery method remain to be agreed.

## Supported field keys and value types

Everything outside the supported field registry must be dropped.

All incoming values are untrusted and must pass backend validation.

**basics**
- `name`: string, max 80
- `oneLineDescription`: string, max 200
- `category`: string, max 80
- `targetMarket`: string, max 120
- `stage`: `"idea" | "mvp" | "launched"`

**problemSolution**
- `problemStatement`: text, max 1000
- `proposedSolution`: text, max 1000
- `uvp`: text, max 300

**market**
- `targetAudience`: string, max 200
- `targetGeography`: string, max 120
- `marketSizeSummary`: string, max 200
- `revenueModel`: array of strings, each max 40, maximum 10 items
- `tam`, `sam`, `som`:
  - `amountUsd`: integer USD or null
  - `description`: string max 160 or null

**traction** (meaningful only when stage is `"launched"`)
- `totalRegisteredUsers`: integer
- `monthlyActiveUsers`: integer
- `mrrUsd`: integer USD
- `momGrowthPercent`: number

**funding**
- `seekingInvestment`: boolean
- `amountRequestedUsd`: integer USD
- `equityOfferedPercent`: number from 0 to 100
- `useOfFunds`: text, max 300

## Units and uncertainty

- Money is always integer US dollars.
- Percentages are numbers: `14.5` means `14.5%`.
- If the deck does not contain a field, omit it or send null so the user can fill it manually.
- Never invent values.
- Use `flag.needs_review` when unsure, including conflicting slides or low confidence.

## Questions for the AI team

1. Are these stage names final?
2. What progress granularity can the service provide?
3. How long does a typical deck take?
4. What are the maximum file size and page count?
5. What confidence scale is used?
6. Is the service asynchronous with polling, or can it use callbacks?
7. Which languages are supported, including Arabic decks?
8. What are the data retention and deletion rules for uploaded decks?

## Backend validation and registry alignment

The backend remains authoritative. The AI provider is treated as an untrusted producer of candidate field values.

Current implementation alignment (`server/src/startup/fields.js` and `server/src/services/ai/sanitizeResult.js`):

- The contract's supported keys match the backend's AI-extractable registry keys (`ai: true`) exactly: the 23 keys listed above.
- Unknown fields, non-object entries, invalid values, and values that fail Zod validation are dropped/rejected by the sanitizer; they do not overwrite stored profile data.
- `sanitizeAiResult` only accepts known AI keys and normalizes/truncates string values before schema validation.
- `planApply` never overwrites a field whose `fieldMeta.source` is `user`.
- `seekingInvestment` is an AI-extractable boolean but is not counted in the "missing" denominator used by the mock/job summary logic; this is an implementation detail, not a provider contract change.
- The backend also stores many non-AI profile fields (website, links, company, leadership, detailed traction/funding/business-model fields). Those are manual/user-managed and are intentionally not part of the AI extraction contract.
- Stage values are exactly `idea | mvp | launched` in both the contract and backend registry.
- Money values are integer USD and percentages are numbers in both the contract and backend registry.

No registry/contract mismatch was found for the listed AI fields. If the AI team changes field names, types, or limits, update `server/src/startup/fields.js` (registry + validation) and this contract together, then re-run sanitization/apply tests.
