# SparkUp backend documentation

This directory documents the implemented backend contracts and the remaining
external or manual dependencies.

## Documents

| Document | Contents |
|---|---|
| [`auth-api.md`](./auth-api.md) | Registration, email verification, login/logout, session restore, password reset, Google authentication, rate limits, cookies, errors |
| [`investor-api.md`](./investor-api.md) | All Investor owner and public endpoints, schemas, response shapes, errors, rate limits, option lists |
| [`investor-notes.md`](./investor-notes.md) | Investor implementation history, decisions, audit evidence, mock status, test results |
| [`startup-api.md`](./startup-api.md) | Startup profile, uploads, analysis, preview/publish, public profile contract |
| [`startup-notes.md`](./startup-notes.md) | Startup implementation decisions, security notes, environment defaults |
| [`ai-pitchdeck-contract.md`](./ai-pitchdeck-contract.md) | Pitch-deck analysis provider contract |

## Implementation status

### Implemented backend functionality

- Authentication: password registration/login/logout, email verification,
  resend/change email, password reset, session restore, role checks, rate
  limits, Origin/content-type checks, Google ID-token login/onboarding/linking.
- Startup: owner profile wizard, uploads, analysis jobs, preview, publish,
  confirmation, public profile, logo/deck serving.
- Investor: owner setup wizard, all profile sections, investments CRUD,
  preview, consent publish, confirmation, visibility, public profile.

### Mock functionality

- Investor matching (`src/services/matching/investorMock.js`) is deterministic
  and returns `source: "mock"` for match summaries, insights, and compatibility
  signals. No real AI matching provider is implemented.
- Startup pitch-deck analysis can run with `AI_PITCHDECK_PROVIDER=mock`.
- DNS website verification can run with `DNS_VERIFY_MODE=mock` for tests/local
  demos.

Mock output is never presented as production AI.

### External dependencies and release limitations

- **Real matching/AI provider:** no provider, credentials, scoring contract, or
  endpoint exists. `MATCHING_PROVIDER` currently accepts only `mock`, and
  production boot intentionally rejects mock matching. A production boot
  therefore requires a real matching provider mode to be added by the AI team.
- **Real Google OAuth smoke test:** Google flows are covered with controlled
  token-verification mocks and one real invalid-credential test. Real Google
  onboarding and account linking still require manual testing with valid
  independent Google accounts and the configured `GOOGLE_CLIENT_ID`.
- **Frontend integration:** the frontend has not been integrated against these
  documented contracts in this backend phase.
- **Manual Postman coverage:** some Investor/Auth flows were manually verified
  by the user; the remaining checklist is reported in the Phase 9 delivery
  report. Automated tests are not a substitute for that manual run.

### Environment

`.env.example` documents the required variables. `src/config/env.js` validates
them at boot and prints only variable names on failure. Production rejects the
mock modes for pitch-deck AI, matching, and DNS verification. Email transport
`memory` is test-only; local/production uses SMTP.

## Conventions

All API responses use:

```json
{ "success": true, "data": { ... } }
```

```json
{ "success": false, "error": { "code": "...", "message": "...", "details": { ... } } }
```

Unsafe requests require `Origin: <CLIENT_URL>` and
`Content-Type: application/json`. Authentication uses the HttpOnly
`su_session` cookie. See each document for endpoint-specific behavior.
