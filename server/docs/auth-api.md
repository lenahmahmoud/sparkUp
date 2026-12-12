# SparkUp — Authentication API Contract

This document describes the implemented authentication backend in
`server/src`. It is derived from the actual routes, Zod schemas, controllers,
services, middleware, and tests. It contains no secrets or cookie values.

## Conventions

- **Base URL:** `/api`
- **Success envelope:** `{ "success": true, "data": { ... } }`
- **Error envelope:** `{ "success": false, "error": { "code": "...", "message": "...", "details"?: { ... } } }`
- **Session:** an HttpOnly cookie named `su_session`. Authentication is
  cookie-based; no bearer token is issued.
- **Cookie attributes:** `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` in
  production. A full session lasts 1 day; `rememberMe: true` extends it to 30
  days. A pending-verification session lasts 1 day.
- **Session storage:** only a SHA-256 hash of the cookie value is stored. A
  missing, expired, or deleted session is treated as anonymous and the cookie
  is cleared.
- **Roles:** `entrepreneur`, `technical`, `investor`.
- **CSRF / transport:** every `POST`, `PUT`, `PATCH`, and `DELETE` requires
  `Origin: <CLIENT_URL>` and `Content-Type: application/json`.
  - Missing/wrong Origin → `403 BAD_ORIGIN`
  - Missing/wrong content type → `415 UNSUPPORTED_MEDIA_TYPE`
  - Malformed JSON → `400 INVALID_JSON`
  - JSON body over 10 KB → `413 PAYLOAD_TOO_LARGE`
- **Validation errors:** Auth bodies use the shared Zod `validate` middleware,
  which returns `400 VALIDATION_ERROR` with `details.fields`. (Investor routes
  use `422`; Auth keeps its existing `400` contract.)
- **Timestamps:** ISO-8601 UTC strings.
- **Email transport:** controlled by `EMAIL_TRANSPORT`. In tests it is
  `memory` (captured in an in-memory outbox); locally it is `smtp` via the
  configured Gmail account. Tokens are placed in the email link, not returned
  by the API.

## Rate limits

Auth limits are defined in `src/services/rateLimit.service.js`. Over-limit
responses are `429 TOO_MANY_REQUESTS` with `Retry-After`.

| Action | Limit | Window | Key |
|---|---:|---:|---|
| `register-ip` | 50 | 1 hour | client IP |
| `register-email` | 5 | 1 hour | normalized email |
| `login-ip` | 100 | 15 minutes | client IP |
| `login` | 10 | 15 minutes | email + client IP |
| `resend-cooldown` | 1 | 60 seconds | user id |
| `resend-hour` | 5 | 1 hour | user id |
| `change-email` | 3 | 1 hour | user id |
| `forgot-ip` | 50 | 1 hour | client IP |
| `forgot-cooldown` | 1 | 60 seconds | normalized email |
| `forgot-hour` | 5 | 1 hour | normalized email |
| `reset-ip` | 60 | 15 minutes | client IP |
| `google-ip` | 100 | 15 minutes | client IP |
| `google-link` | 5 | 15 minutes | user id |

## User object

Every successful Auth response that includes a user returns this shape:

```json
{
  "id": "string",
  "fullName": "string",
  "email": "string",
  "role": "entrepreneur | technical | investor",
  "emailVerified": true,
  "createdAt": "ISO"
}
```

`passwordHash`, `googleId`, session ids, and token hashes are never returned.

## Endpoints

| Method | Path | Auth | Success | Domain errors |
|---|---|---|---|---|
| GET | `/api/auth/session` | Public | `200 { status, user }` | — |
| POST | `/api/auth/register` | Public | `201 { status, user, emailSent }` | `400 VALIDATION_ERROR`, `409 EMAIL_ALREADY_REGISTERED`, `429 TOO_MANY_REQUESTS` |
| POST | `/api/auth/verify-email` | Public | `200 { loggedIn, user }` | `400 TOKEN_INVALID_OR_EXPIRED` |
| POST | `/api/auth/resend-verification` | Pending session | `200 { emailSent: true }` | `401 UNAUTHENTICATED`, `409 ALREADY_VERIFIED`, `429 TOO_MANY_REQUESTS`, `502 EMAIL_SEND_FAILED` |
| POST | `/api/auth/change-email` | Pending session | `200 { user, emailSent }` | `400 SAME_EMAIL`, `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`, `409 ALREADY_VERIFIED`, `409 EMAIL_ALREADY_REGISTERED`, `429 TOO_MANY_REQUESTS` |
| POST | `/api/auth/login` | Public | `200 { status: "authenticated", user }` | `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS`, `403 EMAIL_NOT_VERIFIED`, `429 TOO_MANY_REQUESTS` |
| POST | `/api/auth/logout` | Any | `200 {}` | — |
| POST | `/api/auth/forgot-password` | Public | `200 { message }` | `400 VALIDATION_ERROR`, `429 TOO_MANY_REQUESTS` |
| POST | `/api/auth/reset-password/validate` | Public | `200 { valid: true }` | `400 TOKEN_INVALID_OR_EXPIRED`, `400 VALIDATION_ERROR`, `429 TOO_MANY_REQUESTS` |
| POST | `/api/auth/reset-password` | Public | `200 { passwordReset: true }` | `400 TOKEN_INVALID_OR_EXPIRED`, `400 SAME_PASSWORD`, `400 VALIDATION_ERROR`, `429 TOO_MANY_REQUESTS` |
| POST | `/api/auth/google` | Public | `200` with `authenticated`, `onboarding_required`, or `link_required` | `400 VALIDATION_ERROR`, `401 GOOGLE_TOKEN_INVALID`, `409 GOOGLE_ACCOUNT_CONFLICT`, `409 ACCOUNT_PENDING_VERIFICATION`, `503 SERVICE_UNAVAILABLE`, `429 TOO_MANY_REQUESTS` |
| POST | `/api/auth/google/complete` | Public | `201 { status: "authenticated", user }` | `400 TOKEN_INVALID_OR_EXPIRED`, `400 VALIDATION_ERROR`, `409 EMAIL_ALREADY_REGISTERED`, `429 TOO_MANY_REQUESTS` |
| POST | `/api/auth/google/link` | Public | `200 { status: "authenticated", user }` | `400 TOKEN_INVALID_OR_EXPIRED`, `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS`, `409 GOOGLE_ACCOUNT_CONFLICT`, `429 TOO_MANY_REQUESTS` |
| GET | `/api/me` | Full verified session | `200 { user }` | `401 UNAUTHENTICATED`, `403 EMAIL_NOT_VERIFIED` |

### `GET /api/auth/session`

Session restoration endpoint. It is safe to call anonymously.

- No session → `200 { "status": "anonymous", "user": null }`
- Pending session → `200 { "status": "pending_verification", "user": {...} }`
- Full verified session → `200 { "status": "authenticated", "user": {...} }`

### `POST /api/auth/register`

```json
{
  "fullName": "Ada Lovelace",
  "email": "ada@example.com",
  "password": "StrongPass1",
  "role": "entrepreneur",
  "acceptTerms": true
}
```

- `fullName`: 2–80 characters, trimmed.
- `email`: valid email, normalized to lowercase, max 254 characters.
- `password`: 8–128 characters with at least one lowercase letter, one
  uppercase letter, and one digit.
- `role`: `entrepreneur`, `technical`, or `investor`.
- `acceptTerms`: must be exactly `true`.

Result:

```json
{
  "status": "pending_verification",
  "user": { "emailVerified": false, "...": "..." },
  "emailSent": true
}
```

Registration creates a pending session and a 24-hour `verify_email` token. If
email delivery fails, the account still exists and `emailSent` is `false`.
Registering a verified email returns `409 EMAIL_ALREADY_REGISTERED`. A stale
unverified account (older than 24 hours) is released before a new registration.

### `POST /api/auth/verify-email`

```json
{ "token": "<token-from-the-email-link>" }
```

- If the caller has the matching pending session, the pending session is
  replaced with a full session and the response is
  `200 { "loggedIn": true, "user": {...} }`.
- Otherwise the email is verified without creating a session:
  `200 { "loggedIn": false, "user": {...} }`.
- Tokens are single-use and expire after 24 hours. Invalid, expired, or reused
  tokens return `400 TOKEN_INVALID_OR_EXPIRED`.

### `POST /api/auth/resend-verification`

Requires the pending session cookie. No body is needed. Creates a new
verification token and sends the email. Replaces any earlier verification
token. Returns `200 { "emailSent": true }`.

### `POST /api/auth/change-email`

Requires the pending session cookie.

```json
{ "email": "new-address@example.com" }
```

Updates the unverified account email, invalidates other sessions and tokens,
and sends a new verification email. The current pending session remains valid.
Returns `200 { "user": {...}, "emailSent": true }`.

### `POST /api/auth/login`

```json
{
  "email": "ada@example.com",
  "password": "StrongPass1",
  "rememberMe": false
}
```

- Valid verified credentials → `200 { "status": "authenticated", "user": {...} }`
  and a full session cookie.
- Unknown email or wrong password → `401 INVALID_CREDENTIALS` (the same
  response for both).
- Correct password but unverified email → `403 EMAIL_NOT_VERIFIED` with
  `details.email` and a pending session cookie.

### `POST /api/auth/logout`

Deletes the current session server-side and clears the cookie. Returns
`200 {}` even when no cookie is present.

### Forgot / reset password

`POST /api/auth/forgot-password`:

```json
{ "email": "ada@example.com" }
```

Always returns `200 { "message": "If an account exists for this email, we sent a reset link." }`
whether or not the account exists. Reset tokens expire after 1 hour.

`POST /api/auth/reset-password/validate`:

```json
{ "token": "<token-from-the-email-link>" }
```

Returns `200 { "valid": true }` for a live token, otherwise
`400 TOKEN_INVALID_OR_EXPIRED`.

`POST /api/auth/reset-password`:

```json
{
  "token": "<token-from-the-email-link>",
  "password": "NewStrongPass1",
  "confirmPassword": "NewStrongPass1"
}
```

- The new password follows the registration password rules and must differ
  from the current password (`400 SAME_PASSWORD`).
- The reset token is single-use.
- A successful reset verifies the email if it was still pending, destroys all
  sessions for the user, and returns `200 { "passwordReset": true }`.
- If the caller was logged in as that user, the current cookie is cleared.

### Google authentication

The backend verifies Google ID tokens with `google-auth-library` using
`GOOGLE_CLIENT_ID` as the audience. A credential is accepted only when the
verified payload has a non-empty `sub`, a non-empty email, and
`email_verified === true`.

An email is **authoritative** when it is a `gmail.com` address or the payload
contains a hosted-domain (`hd`) claim. Other email domains are
**non-authoritative** and require the existing password before linking.

`POST /api/auth/google`:

```json
{ "credential": "<Google ID token>", "rememberMe": false }
```

Possible responses:

1. Existing user with the same `googleId` → `200` authenticated and a session.
2. Existing verified account with no `googleId`:
   - Authoritative email → link automatically, `200` authenticated.
   - Non-authoritative email → `200 { "status": "link_required", "linkToken": "...", "email": "..." }`.
3. Existing unverified account:
   - Authoritative email → the stale unverified account is removed and the
     response is `200 { "status": "onboarding_required", "signupToken": "...", "profile": { "fullName", "email" } }`.
   - Non-authoritative email → `409 ACCOUNT_PENDING_VERIFICATION`.
4. Email already linked to a different Google account → `409 GOOGLE_ACCOUNT_CONFLICT`.
5. New Google user → `200 { "status": "onboarding_required", ... }`. No user is
   created until `/google/complete`.
6. Invalid or expired token → `401 GOOGLE_TOKEN_INVALID`.
   Google certificate retrieval failure → `503 SERVICE_UNAVAILABLE`.

The Google onboarding/link tokens expire after 10 minutes and are single-use.

`POST /api/auth/google/complete`:

```json
{
  "signupToken": "<signupToken>",
  "role": "investor",
  "acceptTerms": true,
  "rememberMe": false
}
```

Creates a verified Google-only account (no password hash), creates a full
session, and returns `201 { "status": "authenticated", "user": {...} }`.
A duplicate email returns `409 EMAIL_ALREADY_REGISTERED`.

`POST /api/auth/google/link`:

```json
{
  "linkToken": "<linkToken>",
  "password": "ExistingPass1",
  "rememberMe": false
}
```

Requires the existing account password. A wrong password returns
`401 INVALID_CREDENTIALS` without consuming the link token, so the user can
retry. Google-only accounts cannot use this endpoint. On success the Google id
is attached, the link limit is reset, a full session is created, and the
response is `200 { "status": "authenticated", "user": {...} }`.

## Protected access

All non-auth feature routes are mounted after `requireAuth` in
`src/routes/protected.routes.js`:

- No usable session → `401 UNAUTHENTICATED`.
- Pending-verification session → `403 EMAIL_NOT_VERIFIED`.
- A full-verified session is required.
- `GET /api/me` returns the current user.
- Owner feature routes add their own role guards, for example Investor owner
  routes require `role: "investor"` and return `403 FORBIDDEN` otherwise.

## Environment dependencies

| Variable | Purpose |
|---|---|
| `CLIENT_URL` | Required Origin for unsafe requests and base for email/public links |
| `MONGODB_URI` | Users, sessions, and auth tokens |
| `GOOGLE_CLIENT_ID` | Audience for Google ID token verification |
| `EMAIL_TRANSPORT` | `smtp` or `memory` (`memory` only when `NODE_ENV=test`) |
| `GMAIL_USER` / `GMAIL_APP_PASSWORD` | SMTP delivery when `EMAIL_TRANSPORT=smtp` |

`env.js` validates these at boot. Missing or invalid values stop startup with
the variable names only.

## Verification status

- Standard registration, verification, login, logout, session persistence,
  password reset, role protection, rate limiting, cookie flags, Origin checks,
  and content-type checks are covered by the automated tests in
  `tests/phase1.test.js`, `tests/phase3.test.js`, `tests/phase4.test.js`,
  `tests/phase5.test.js`, `tests/phase6.test.js`, and `tests/app.test.js`.
- Google token verification, onboarding, automatic linking, link-required,
  conflict, hosted-domain rules, and rate limits are covered with controlled
  token-verification mocks in `tests/phase6.test.js`. One test uses the real
  verifier with an invalid credential and expects `401` (or `503` when Google
  certificates are unreachable).
- **Real Google onboarding and account linking have not been manually tested
  with independent Google accounts.** They must be treated as pending manual
  verification until executed against the real `GOOGLE_CLIENT_ID`.
- Frontend integration has not been performed; this document describes backend
  behavior only.
