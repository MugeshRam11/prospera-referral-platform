# Private enrollment

## Phase A audit

Base: main at 47ec452. The working tree was clean. The local origin/feature/invite-only-onboarding-v2 points to the same commit. Separate beta and admin branches include Next.js source and additional migrations. Main contains compiled Next.js assets only. Its API routes cover auth, agency, profile, KYC, bank accounts, referrals, admin and private documents. The two existing migrations establish the core schema and agency/KYC/settings extensions.

Registration creates a pending referral partner with Argon2id and email OTP. Login uses hashed opaque sessions and throttling. Role/status middleware and scoped referral queries are reusable. Agency invitations previously stored and listed raw tokens and did not bind joining to the verified email. KYC and bank reviews already have separate records. Mobile verification, delegated service permissions and versioned referral forms require later phases.

Vitest/Supertest cover auth and referrals with mock repositories, plus a separate PostgreSQL integration suite. Compose provisions a development database. The VPS wrapper targets dev/test and requires server-local configuration.
