# Investor API (Phase 0 stub)

Phase 0 implements routing/mounting scaffolding only. Real investor profile behavior is added in later phases.

## Owner (investor role only)

### GET `/api/investors/me`
- Auth: `requireAuth` + `requireRole('investor')`
- Rate limit: `investor-read`
- Phase 0 response: `200 { "success": true, "data": { "investor": null } }`

## Public (any authenticated role)

### GET `/api/investors/:slug`
- Auth: `requireAuth` (any role)
- Rate limit: `investor-read`
- Phase 0 response: `404 { "success": false, "error": { "code": "INVESTOR_NOT_FOUND", "message": "Investor profile not found" } }`

## Notes
- Owner routes are mounted at `/api/investors/me` before public `/api/investors/:slug`.
- Investor routes do not accept multipart uploads; existing CSRF/content-type guard applies.
- Wrong Origin on investor routes currently returns `403 BAD_ORIGIN` (real csrfGuard behavior for non-startup routes).
