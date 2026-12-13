# Private enrollment

For the current verification contract and rollout requirements see [Dual-channel verification](otp-verification.md).

## Phase A audit

Base: main at 47ec452. The working tree was clean. The local origin/feature/invite-only-onboarding-v2 points to the same commit. Separate beta and admin branches include Next.js source and additional migrations. Main contains compiled Next.js assets only. Its API routes cover auth, agency, profile, KYC, bank accounts, referrals, admin and private documents. The two existing migrations establish the core schema and agency/KYC/settings extensions.

Registration creates a pending referral partner with Argon2id and email OTP. Login uses hashed opaque sessions and throttling. Role/status middleware and scoped referral queries are reusable. Agency invitations previously stored and listed raw tokens and did not bind joining to the verified email. KYC and bank reviews already have separate records. Mobile verification, delegated service permissions and versioned referral forms require later phases.

Vitest/Supertest cover auth and referrals with mock repositories, plus a separate PostgreSQL integration suite. Compose provisions a development database. The VPS wrapper targets dev/test and requires server-local configuration.

## Phase B contract

Set `ONBOARDING_ORIGIN` to the exact authorized origin serving both the page and API. Production requires HTTPS for the enrollment cookie. An unset origin permits API token issuance but omits inviteUrl. Deliver each invitation privately. The one-time issuance response includes a bearer token. Exclude request and response bodies and cookies from logs at the reverse proxy and application monitoring layers.

| Route under /api/v1 | Contract |
| --- | --- |
| POST /invitations | Active platform admin. Send {"purpose":"PARTNER_CHOICE"} for a single-use link without a predetermined email or type. For bound links supply email and purpose (FREELANCER or AGENCY_OWNER). Returns 201 with inviteUrl when configured. |
| GET /invitations | Active platform admin. Latest 200 invitations, including effective expiry and status. |
| DELETE /invitations/:id | Active platform admin. Revokes a pending invitation and its enrollment session. |
| POST /agency/:id/invitations | Active owner or admin within that agency. Owners may delegate agency admin or agent membership. Agency admins may invite agents. |
| POST /invitations/exchange | JSON body containing token. Sets an HttpOnly SameSite=Strict enrollment cookie, valid for 15 minutes. Another exchange rotates the cookie. |
| GET /auth/register/context | Returns email and purpose. PARTNER_CHOICE returns a null email. |
| POST /auth/register | Existing registration payload plus enrollment cookie. PARTNER_CHOICE requires accountType FREELANCER or AGENCY_OWNER and binds the submitted email and type atomically. Requires both contact proofs. Atomically consumes the invitation, creates a partner pending approval and attaches invited agency membership. |
| POST /agency/join | Existing account path. Requires matching verified email and valid agency invitation. Shares the single-use claim with registration. |

The /invite/ page receives the token in a URL fragment, clears it before exchange, and restores the form on reload using the cookie. The server rejects missing, expired, revoked, used or email-mismatched enrollment. Invitations expire after seven days. Auth, OTP and exchange routes share a production PostgreSQL IP limit of 120 requests per minute. Configure the ingress for the intended proxy topology before a shared-host rollout. Existing login throttles also apply.

The migration extends agency_invitations, converts legacy raw tokens to SHA-256 in place, adds the intended account type, a hashed temporary session with expiry and a redeemed-user reference. Apply using the existing migration workflow after review. Coordinate the API cutover with the migration because the old API expects the raw column. A backup predating migration contains legacy credentials.

Build and test with npm ci, npm run prisma:generate, npm run build, npm run lint and npm test against a migrated disposable PostgreSQL database. npm run test:browser uses the built backend, a test database named prospera_test and installed Edge (or set BROWSER_CHANNEL to chrome). The main checkout has email OTP generation/verification but no email delivery transport. Mail delivery, mobile verification and the extended wizard are Phase C dependencies.

## Verification record

Phase A baseline: after Prisma Client generation, 98 unit tests passed. Phase B: all three migrations applied to a fresh loopback PostgreSQL test database. All 114 Vitest cases passed, including pending email verification, concurrent registration, expiry, revocation after exchange, session rotation and agency scope. An independent headless Edge run passed the invitation-to-account flow and refresh checks. TypeScript build, full typecheck and ESLint passed. The migration was exercised against synthetic data only. Production email delivery and a deployed onboarding origin remain unverified.

## Client beta release

The beta port is based on 0c0410d. All 139 entries in the December 12 VPS source manifest match that release after line-ending normalization. The dedicated onboarding origin is `https://onboarding.betareferral.prosperaglobal.ae`. Set ONBOARDING_ORIGIN on the beta API and notification worker. Existing agency invitation mail is queued transactionally. New agency tokens can be reconstructed by the worker using a purpose-specific HMAC over the invitation UUID and the server secret. Legacy tokens continue to validate by hash. Reissue a pending legacy invitation if a queued email has not yet been delivered.

For cutover, use the beta deployment identity and its database migration credentials. Verify a restorable backup, coordinate the API, web and notification worker release with the column rename, and preserve the existing frontend build-time API origin. Route the new TLS hostname to the beta API for /invite/ and the required enrollment endpoints. Verify the TLS certificate and negative registration checks on both the original beta API and the new origin before issuing a recipient link.

## Partner choice

In Admin > Users, select Create onboarding link. Copy the private URL before dismissing it. Each new account needs its own link. Opening it rotates the temporary session. Only successful registration consumes it. Agency membership requires an agency invitation.

Migration 20261213000000_partner_choice allows null email exclusively for unredeemed partner-choice invitations with no agency. Before the dual OTP migration the beta blocked legacy OTP verification and resend routes and left new accounts pending verification.
