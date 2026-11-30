# Prospera post-beta workflow review

Base branch `beta/release-candidate-20261128`, base commit `2a4b22c7336f9dfb26539ff8b412840481d1d855`. The review used an isolated PostgreSQL cluster, synthetic properties and seven dedicated test accounts.

## Roles and handoffs

| Business role | Existing identity | Authority |
| --- | --- | --- |
| Platform admin | ADMIN | Configure services, users, operational assignees and commission rules. Approve property publication and oversee quotations and integrations. |
| Coordinator | COORDINATOR | Work unclaimed intake and referrals on the coordinator’s desk. Request information, prepare prices, assign or reassign operational agents, record activity and follow-ups. |
| Agency owner | AGENT with agency owner membership | Review the agency pipeline, act on another member’s submissions and manage the team. |
| Agency admin | AGENT with agency admin membership | Review and forward agency submissions and supervise team activity. |
| Agency member | AGENT with agency member membership | Save drafts and submit to the agency approval queue. Follow the original referral, released price and commission estimate. |
| Independent agent | AGENT with independent agent type | Submit directly to Prospera and monitor personal referrals without registering an agency. |
| Referral partner | REFERRAL_PARTNER | Submit corporate partner referrals directly to Prospera and see personal progress and released pricing. |

Agency approval places a member referral into Prospera intake. A coordinator assigns operational work using the explicit assignee roster. The originating referrer and agency remain attached throughout. Eligible independent agent accounts need an administrator to enable operational assignment before appearing in the assignment list.

## Prices, commissions and property publication

The admin editor handles property, package, service and global rules in that priority order. A service’s configured basis points supply the final default. Active dates are inclusive. Scope, currency and deal-value range determine overlap. Fixed amounts use decimal amounts, and percentage rules use integer basis points. Updates write an audit record and increment the rule version. Submitted priced referrals and approved quotations retain their applicable terms. A won referral records the agreed amount and eligibility for clearance. Payout execution remains disabled.

An unspecified advisory price stays pending. Information requests, itemized pricing, submission for approval, release and revisions are separate quotation versions. Platform admins can approve by default. The optional `QUOTE_APPROVER_ROLE=COORDINATOR` policy allows coordinator approval within existing referral access rules. The person submitting a version for approval cannot approve it. External users see released charges and information requests.

The manual property interface accepts off-plan, ready and resale inventory. Each import starts in Imported. The administrator moves it through Pending Review and Approved before publication. An updated import returns to Imported. The catalogue links a published listing to the referral by its persistent ID. General enquiries can still be submitted without selecting a specific listing.

## Database migrations

| Migration | Effect |
| --- | --- |
| 20261128150000_business_workflow | Adds package and currency rule scope, nullable unknown deal value, stored commission terms and quotation versions. Adds attribution and scope validation, commission selection and a transactional CRM intake event. |
| 20261129130000_operational_assignment | Adds the assignee eligibility flag with a default of false. |
| 20261129140000_outcome_snapshot | Records the agreed outcome and applicable amount for clearance when a referral is won. |

The existing role enums are preserved. Historical referrals lacking a trustworthy stored rate may show pending terms. These migrations intentionally avoid reconstructing historical entitlements from current rates.

## Leadrat verification

The existing website implementation is in `server/leadrat/client.ts` in the sibling Prospera-AdsavvyLLP checkout. Its bundled provider contract is `src/openapi.json`. The Enterprise contract documents tenant-scoped token exchange with an API key and secret, bearer-authenticated lead creation and retrieval by lead GUID. Prospera uses polling. The website connector also has separate [public documentation](https://apidocs.leadrat.com/index.php/docs/technical-documentation-for-crm-api-integration-with-websites/).

The worker is opt-in. It requires `LEADRAT_DELIVERY_ENABLED=true`, `LEADRAT_API_KEY`, `LEADRAT_SECRET_KEY` and `LEADRAT_TENANT`. When an approved deployment is configured, run `npm run crm:worker` separately from the web server. The worker requires consent covering the named CRM provider. The outbound payload includes contact details and referral attribution. A unique intake event and atomic claim limit creation to one dispatch. A response with an unconfirmed outcome is held for reconciliation. If a worker stops after claiming a creation, inspect that referral reference in Leadrat before any manual recovery.

Polling maps the returned GUID and records monotonic status updates. To release a CRM note, its creator and any recorded last editor must be in `LEADRAT_PUBLIC_NOTE_AUTHOR_IDS`, a comma-separated list of authorized provider IDs. The message must begin with `[Prospera referral update] `. Other communications stay out of referrer-facing records. Polling never changes referral ownership, agency approval, financial eligibility or consent.

The provider contract lists project and property inventory APIs. Tenant permissions, remote identifiers, real progress updates and automatic inventory import still require tenant validation. No credentials or live client records were used to test the remote provider. Manual inventory publication is available.

## Review evidence

The browser exercised seven separate sign-ins, property review and publication, commission rule creation and editing, direct and agency referrals, quotation submission and independent release. The protected screens used compiled Next.js assets in Chrome against a local running API and PostgreSQL. The desktop and mobile viewport widths were 1366 and 375 pixels.

| Screen | Desktop | Mobile |
| --- | --- | --- |
| Commission editor | [Desktop](workflow-review-evidence/commission-editor-1366.png) | [Mobile](workflow-review-evidence/commission-editor-375.png) |
| Configured rules | [Desktop](workflow-review-evidence/commission-rules-1366.png) | [Mobile](workflow-review-evidence/commission-rules-375.png) |
| Property publication | [Desktop](workflow-review-evidence/admin-publication-1366.png) | [Mobile](workflow-review-evidence/admin-publication-375.png) |
| Referrer property catalogue | [Desktop](workflow-review-evidence/published-catalogue-1366.png) | [Mobile](workflow-review-evidence/published-catalogue-375.png) |
| Coordinator quotation | [Desktop](workflow-review-evidence/coordinator-quotation-1366.png) | [Mobile](workflow-review-evidence/coordinator-quotation-375.png) |
| Released quotation | [Desktop](workflow-review-evidence/released-quotation-1366.png) | [Mobile](workflow-review-evidence/released-quotation-375.png) |

The [browser run record](workflow-review-evidence/run.json) identifies the synthetic referral references, frozen estimate and quotation transitions. The integration suite includes live local PostgreSQL triggers and simulated Enterprise provider responses.

The complete run passed 191 tests across 16 files, backend lint and both production builds. For property referral REF-2026-211233, the AED 125,000 deal retained its AED 2,812.50 estimate after the property agent rate changed from 2.25% to 4%. The browser also confirmed rejection of overlapping rules and reversed effective dates. For advisory referral REF-2026-531827, the original AED 1,250.55 release remained in history after the revised AED 1,305.10 release.

To repeat the browser checks, use the [Playwright script](../tests/browser/post-beta-workflow.py) with Python Playwright and Chrome. Set `PROSPERA_REVIEW_FRONTEND_BUILD` to the compiled Next.js directory, `PROSPERA_REVIEW_API_PORT` to the isolated loopback API port, and `PROSPERA_REVIEW_OUTPUT` to the desired screenshot directory. `PROSPERA_REVIEW_ACCOUNTS` points to a private JSON array of email and password objects for the seven seeded identities. The script uses email local parts admin, coordinator, owner, agency-admin, member, agent and partner. Seed owner, agency-admin and member in the same agency plus active real-estate and corporate-advisory services. Use a database reserved for testing because this script creates review fixtures.

## Changed files

- `docs/post-beta-workflow-review.md`
- `docs/workflow-review-evidence/admin-publication-1366.png`
- `docs/workflow-review-evidence/admin-publication-375.png`
- `docs/workflow-review-evidence/commission-editor-1366.png`
- `docs/workflow-review-evidence/commission-editor-375.png`
- `docs/workflow-review-evidence/commission-rules-1366.png`
- `docs/workflow-review-evidence/commission-rules-375.png`
- `docs/workflow-review-evidence/coordinator-quotation-1366.png`
- `docs/workflow-review-evidence/coordinator-quotation-375.png`
- `docs/workflow-review-evidence/published-catalogue-1366.png`
- `docs/workflow-review-evidence/published-catalogue-375.png`
- `docs/workflow-review-evidence/released-quotation-1366.png`
- `docs/workflow-review-evidence/released-quotation-375.png`
- `docs/workflow-review-evidence/run.json`
- `frontend/src/app/admin/commission-rules/page.tsx`
- `frontend/src/app/admin/commissions/page.tsx`
- `frontend/src/app/admin/integrations/page.tsx`
- `frontend/src/app/admin/layout.tsx`
- `frontend/src/app/admin/properties/page.tsx`
- `frontend/src/app/admin/users/page.tsx`
- `frontend/src/app/globals.css`
- `frontend/src/app/properties/page.tsx`
- `frontend/src/app/quotations/page.tsx`
- `frontend/src/app/referrals/new/page.tsx`
- `frontend/src/app/services/page.tsx`
- `frontend/src/components/CreateReferralModal.tsx`
- `frontend/src/components/DashboardShell.tsx`
- `frontend/src/components/Header.tsx`
- `frontend/src/components/Orientation.tsx`
- `frontend/src/components/PropertyCatalogue.tsx`
- `frontend/src/components/ReferralDetailModal.tsx`
- `frontend/src/components/Sidebar.tsx`
- `frontend/src/lib/api.ts`
- `frontend/src/lib/utils.ts`
- `frontend/src/types/index.ts`
- `package.json`
- `prisma/migrations/20261128150000_business_workflow/migration.sql`
- `prisma/migrations/20261129130000_operational_assignment/migration.sql`
- `prisma/migrations/20261129140000_outcome_snapshot/migration.sql`
- `prisma/schema.prisma`
- `src/modules/admin/admin.service.ts`
- `src/modules/admin/admin.validation.ts`
- `src/modules/auth/auth.repository.ts`
- `src/modules/commissions/commission-rules.routes.ts`
- `src/modules/integrations/integrations.routes.ts`
- `src/modules/integrations/leadrat.adapter.ts`
- `src/modules/integrations/worker.ts`
- `src/modules/properties/property.service.ts`
- `src/modules/referrals/quotation.routes.ts`
- `src/modules/referrals/referral.controller.ts`
- `src/modules/referrals/referral.repository.ts`
- `src/modules/referrals/referral.routes.ts`
- `src/modules/referrals/referral.schemas.ts`
- `src/modules/referrals/referral.service.ts`
- `src/routes/index.ts`
- `tests/browser/post-beta-workflow.py`
- `tests/integration/agency-review.integration.test.ts`
- `tests/integration/business-workflow.integration.test.ts`
- `tests/prisma.referral.repository.test.ts`
- `tests/referral.test.ts`
- `tests/role.authorization.personas.test.ts`
