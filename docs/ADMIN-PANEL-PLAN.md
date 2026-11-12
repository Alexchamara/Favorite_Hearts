# Favorite Hearts: Admin Panel Plan (v2)

Approved by the owner on 12 November 2026. Nothing is built yet. OWNER-DECISIONS.md overrides this plan wherever they conflict.

## Context

There is already a staff workspace at `/app/staff`, inside the member app (`apps/member/src/features/staff/*`). It covers:

- **Both roles:** the documents queue and the reports queue.
- **Owner only:** payments, plans and prices, payment details, and the 3 service switches.

These are backed by `apps/api/src/routes/staff.ts` and `owner.ts`. The backend enforces two-step login, and so does the database (`app.is_staff()` and `app.is_owner()`). Decisions are written to the append-only `audit_event` table.

**Missing controls.** There is no way to:

- look a member up, suspend or ban them, or moderate photos directly. The database already allows these, but nothing calls them.
- manage staff, except through the CLI `apps/api/scripts/staff.ts`, which writes no audit row.
- read the audit log, failed emails or background jobs.
- change limits that are hard-coded in `packages/shared`.

**Security gaps:**

- Staff sessions last 30 days and renew as they are used (`apps/api/src/auth.ts:134`).
- Staff share an origin and cookies with the member app.
- No owner action asks you to confirm who you are again.
- `/api/v1` has no CSRF check, and `readJson` (`http.ts:67`) accepts any content type.
- Repeated wrong two-step codes or backup codes don't lock the account.
- The initial password alone lets someone enrol two-step login.
- Audit rows record no IP address, device or session, and `correlationId` is never filled in.
- Sign-ins and staff changes aren't audited.
- Audit rows can be deleted.

**Goal:** an admin panel on its own subdomain that controls the whole site and stays safe even if a staff password leaks or the member app has a bug.

## Owner decisions (12 Nov 2026)

| # | Decision |
|---|---|
| A1 | Separate admin app at `admin.favoritehearts.com`, behind Cloudflare Access. Subdomain, hosting and Access are all free. |
| A2 | Only two roles: owner and backup reviewer. Checks move to named permissions so a role can be added later. |
| A3 | Passkeys are the main second factor, with an authenticator app (TOTP) and backup codes as the fallback. |
| A4 | All four new areas: Members & content, Dashboard & logs, Staff management, Editable rules. |
| A5 | Suspension: the profile is hidden and the member is blocked from acting. Plan time is paused (the expiry moves forward when they are unsuspended), and connections are kept. |
| A6 | A ban blocks re-registration with the same email and phone for 6 months, using the existing keyed hashes in `retained_identity`. |
| A7 | Alerts go to a new dedicated mailbox, `security@favoritehearts.com`, set in `SECURITY_ALERT_EMAIL`. The owner creates it, and I use a placeholder until then. |
| A8 | No location limit. Protection is the Access email code, then password, then passkey. |
| A9 | Build order: security first, then the app shell, then staff and audit, then members, dashboard, rules, hardening. |

## Architecture: one origin for the admin

```
browser ──► admin.favoritehearts.com  (Cloudflare Access: only the 2 staff emails, one-time email code)
              ├─ /*        Cloudflare Pages: apps/admin static build, strict _headers CSP
              └─ /api/*    Pages Function proxy ──► API (Fly/Railway) /admin/*
                           forwards Cf-Access-Jwt-Assertion; API verifies it
```

- **Same origin:** the app and its API sit on one host, so there is no CORS. The admin cookie can be `SameSite=Strict`, host-only, and never sent to the member host.
- **Passkeys:** the passkey site ID (`rpID`) is simply `admin.favoritehearts.com`.
- **API check:** in production the API accepts `/admin/*` only with a valid Cloudflare Access token (JWKS from the team domain, audience tag checked). The API host can't be used to get round Access. In development and tests a stub verifier is used.

## Security layers

Each layer must hold on its own.

### 1. Edge
- **Access policy:** a Cloudflare Access app on `admin.favoritehearts.com` allows the two staff emails, with a one-time email code and a 24-hour Access session.
- **Token check:** the API checks the Access token with `jose` (new dependency).

### 2. Separate sign-in
- **Second Better-Auth instance** (`createAdminAuth`, next to `createAuth` in `apps/api/src/auth.ts`):
  - `basePath: '/admin/auth'`
  - `baseURL` is the admin origin, and `trustedOrigins` is only the admin origin
  - `cookiePrefix: 'fha'`, with `sameSite: 'strict'` and `secure`
  - `disableSignUp`
- **Shared tables, separate cookies:** it uses the same `auth_*` tables, but the cookie name and host differ.
- **Kept apart:**
  - The member `loadSession` refuses staff users.
  - The new `loadAdminSession` refuses anyone without an active `staff_member` row.

### 3. Factors
- **Password:** 12+ characters (existing `staff-accounts.ts:26`).
- **Passkeys:** the `@better-auth/passkey` plugin (new dependency).
- **TOTP:** the existing `twoFactor` plugin.
- **Session gate:** a session gets staff powers only when the account has at least one passkey or TOTP **and** the session was completed with one. Session metadata records `amr: passkey|totp|backup_code`.
- **Lockouts:**
  - Per account: 5 wrong TOTP or backup codes lock the account for 15 minutes and send an alert. This reuses the counter pattern of `clearCounter`/`login-fail` in `auth.ts:175-205`.
  - Per IP address: backup codes get their own limit of 5 per minute.
- **Turnstile:** stays on admin sign-in (existing `turnstile.tsx`).

### 4. Invites replace typed passwords
- **The invite:** `staff_invite` stores a hash of a single-use, 24-hour token, plus the email and role.
- **The invite page:** the new staff member sets their own password, then must register a passkey or TOTP in the same flow. The account gets no session until both are done.
- **CLI:** `scripts/staff.ts add` now prints an invite link. It is used only for the first owner.

### 5. Sessions
- **Lifetime:** at most 8 hours, and 30 minutes of inactivity signs you out. Last activity is kept on the session row and checked in `loadAdminSession`.
- **Sessions screen:** lists your sessions (device, IP address, last active), with revoke one or revoke all.
- **New-device alert:** a sign-in from a new device sends an alert. A device is a hash of the user agent plus the first 3 parts of the IP address.

### 6. Step-up check
- **`requireStepUp()` middleware:** needs a passkey or TOTP check within the last 5 minutes, stored as `stepUpAt` on the session. Otherwise it answers `403 STEP_UP_REQUIRED`, and the UI asks for the check and retries.
- **Guarded actions:**
  - payment approve, refund, delete, or settlement correction
  - payment-details change
  - plan grant or revoke, and plan or price changes
  - service switches
  - staff invite, revoke or two-step reset
  - ban, suspend, capacity change
  - rule edits
  - audit or member export
- **Typed reason:** required on every one of these actions (reasons already exist on most).

### 7. Request integrity
On every `/admin/*` request:

- Hono `csrf({ origin: adminOrigin })` runs on write methods.
- `Content-Type: application/json` is required (an admin variant of `readJson`).
- The `X-FH-Admin: 1` header is required.
- The existing `secureHeaders`, `no-store` and body limits from `app.ts:136-174` are reused.

The admin app's `_headers` set:

- a strict CSP: `default-src 'self'`, no inline scripts, `connect-src 'self'`, `frame-ancestors 'none'`, `require-trusted-types-for 'script'`
- HSTS
- `noindex`

### 8. Permissions
- **The map:** `packages/shared/src/permissions.ts` maps each action to the roles allowed, for example `{ 'payments.approve': ['owner'], 'reports.decide': ['owner','backup_reviewer'], … }`.
- **`requirePermission(p)`** replaces `requireStaff(...)`. It is added in `middleware/session.ts` and reuses the same two-step logic.
- **The UI** hides what the role can't do, but the server and RLS decide. The `app.*` policies and functions stay the final check.

### 9. Audit
- **Migration `0017`** adds to `audit_event`:
  - `session_id`
  - `ip` (shortened: an IPv4 /24 prefix or IPv6 /48)
  - `user_agent` (first 200 characters)
  - `prev_hash`
  - `row_hash`: sha256 of the previous hash plus the row, set by a trigger, so a gap or edit is detectable
- **Request IDs:** a middleware fills `correlationId` on every request.
- **DELETE is refused** by a trigger unless `app.retention_purge` set the local flag `app.retention = on`. The 6-month rule still works.
- **Newly audited:**
  - sign-in, sign-in failure, lockout
  - passkey or TOTP added or removed; backup codes regenerated
  - invite, revoke, reset
  - opening a member's page; revealing a contact
  - exports
  - viewing the payment list or a payment's detail
- **`lib/audit.ts`** fills the new fields automatically from `c.var`.

### 10. Alerts
- **What triggers one:**
  - payment details changed
  - staff invite, revoke or reset
  - two-step method changed
  - lockout
  - ban
  - sign-in from a new device
  - an audit chain check failing
- **How they're sent:** each queues a `security_alert` template in `notification_outbox` to `SECURITY_ALERT_EMAIL`. The existing `notifications.send` job and Resend deliver it.

### 11. Data minimisation
- **Contacts:** masked in every list (`07•• ••• 894`). Revealing one is a separate endpoint and is audited.
- **Documents and receipts:** only through the existing 120-second signed links.
- **Reported content:** shown on its own, never the member's whole private gallery.

### 12. Recovery (§10)
- **Owner devices:** the owner registers two passkeys on different devices, plus TOTP, plus printed backup codes.
- **Last resort:** `staff.ts reset-2fa` needs direct database access. It now writes an audit row and sends an alert.
- **Runbook:** `docs/ADMIN-RUNBOOK.md` covers setup, Access, recovery and the backup reviewer leaving.

## Panel contents

| Area | Who | Contents |
|---|---|---|
| Dashboard | both | Queue counts and the oldest item against the 48-hour promise; auto-hidden items; switch states; recent alerts (owner) |
| Review → Documents, Reports | both | Existing screens moved over. Reports gain "restore auto-hidden" and flag reporters who keep making false reports |
| Review → Photos | both | Reported and hidden photos: hide or restore, with a reason |
| Members | both; payments owner only | Search by name, email, phone, payment reference or profile ID. Member page: account, profiles, managers, verification history, reports made and received, block count, sessions, payments (owner). Actions: suspend or unsuspend the account or a profile; hide or restore a profile; sign the member out everywhere; ban (owner); managed-profile limit (owner) |
| Payments, Plans, Payment details | owner | Existing screens moved over, with the step-up check |
| Messages | owner | Notification outbox: failed and queued emails and SMS, retry or cancel |
| Settings | owner | Service switches (existing) and **editable rules** |
| Staff | owner | Invite, revoke, reset two-step login, sessions |
| Audit log | owner (backup sees only their own actions) | Filters by person, action, item and date; chain check status; CSV export |
| System | owner | pg-boss job runs and failures, failed file deletions, retention runs |
| My security | both | Passkeys, TOTP, backup codes, sessions, change password |

**Editable rules.** Table `platform_setting` has: `key`, `value` (jsonb), `updated_by`, `updated_at`. It comes with:

- a `platform_setting_history` table
- a typed registry in `packages/shared/src/settings.ts`: key, type, minimum, maximum, default (the current constants)
- the SQL function `app.setting(key)`, used by the RLS functions and SQL thresholds

The first keys:

- `REQUEST_COOLDOWN_DAYS`
- `SHORTLIST_LIMIT`
- `MAX_PHOTOS`
- the report hide thresholds (serious 1, other 3)
- `RENEWAL_GRACE_DAYS`
- `RENEWAL_WINDOW_DAYS`
- `DEFAULT_MANAGER_CAPACITY`

**Suspension (A5).**

- The new functions `app.suspend_account(user, reason)` and `app.unsuspend_account(user)` (security definer, role-checked, audited) set `member_account.status` and hide that member's profiles.
- They record `suspended_at`. On unsuspend, `entitlement_event` gets a `replace` row whose expiry moves forward by the suspended time.
- Connections stay, but the API refuses every action by the member (the existing `ACCOUNT_SUSPENDED` path in `requireMember`).

**Ban (A6).** `app.ban_account` (owner only) suspends the account, writes the keyed hashes to `retained_identity` with `banned = true` and a 6-month `purge_after`, and ends the member's sessions.

## Phases

Each phase ends with a commit, an `admin-N` tag and a stop for review. Work runs on the new branch `feat/admin-panel`, cut from `main` after the current branch's uncommitted open-browsing change (0016) is settled by the owner. Migrations are applied to Neon only when the owner asks.

1. **admin-1: Security foundation (API only).**
   - `createAdminAuth` with passkey and TOTP, and `loadAdminSession` with idle and absolute limits.
   - `requirePermission`, `requireStepUp`, CSRF, JSON and header guard.
   - Access token verifier (stub in tests), per-account lockout, request IDs.
   - Migration `0017`: audit columns, hash chain, delete trigger, `staff_invite`, passkey table, session `step_up_at`/`last_active_at`.
   - Alert template.
   - The existing staff and owner routes are mounted again under `/admin/*` with permissions. The old `/api/v1/staff|owner` routes stay until admin-2 ships, then are removed.
2. **admin-2: Admin app shell.**
   - `apps/admin` (Vite 7 + React 19 + react-router + TanStack Query), reusing `apps/member/src/components/ui` through a shared copy, or a new `packages/ui` if the duplication is large.
   - Sign-in, invite and enrolment pages, the step-up dialog, My security.
   - `StaffApp`, `ReportsQueue`, `PaymentsQueue`, `PlansAdmin`, `PaymentDetailsAdmin` and `ServiceAdmin` move over.
   - The Pages Function proxy and `_headers`.
   - The member app's `/staff` redirects to the admin site.
   - A sandbox launch config, `admin-sandbox`.
3. **admin-3: Staff management and audit.**
   - Staff routes and screens, the audit viewer and export, the chain check job.
   - The `staff.ts` CLI now audits and sets `grantedBy`.
   - `docs/ADMIN-RUNBOOK.md`.
4. **admin-4: Members and moderation.**
   - Migration `0018` with the suspend, unsuspend, ban, profile hide, photo hide and capacity functions.
   - Member search and the member page; the photo queue; restoring auto-hidden reports.
5. **admin-5: Dashboard, Messages and System screens.**
6. **admin-6: Editable rules.**
   - Migration `0019` with `platform_setting`.
   - The settings registry; API and SQL switched over to live values; the Settings screen.
7. **admin-7: Hardening.**
   - A route-by-role matrix test across every `/admin/*` route.
   - A `/security-review` pass and an OWASP ASVS level 2 checklist.
   - Update `docs/ARCHITECTURE.md`, `docs/OWNER-DECISIONS.md` (record A1–A9) and `docs/ADMIN-PANEL-PLAN.md`.
   - List what goes to the independent security reviewer.

## Critical files

**API**
- `apps/api/src/auth.ts`: `createAdminAuth`.
- `apps/api/src/app.ts`: mount `/admin/*` with its guards.
- `apps/api/src/middleware/session.ts`: `loadAdminSession`, `requirePermission`, `requireStepUp`. It reuses `recentSignIn` and `requireStaff` logic.
- `apps/api/src/lib/audit.ts`: fill the new fields.
- `apps/api/src/lib/staff-accounts.ts`: invites.
- `apps/api/src/lib/rate-limit.ts`: reuse for the lockouts.
- `apps/api/src/messaging/templates.ts`: `security_alert`.
- `apps/api/src/routes/staff.ts` and `owner.ts`: moved under `routes/admin/`.
- New `routes/admin/{members,photos,staff,audit,messages,system,settings,security}.ts`.

**Database**
- `apps/api/drizzle/0017+`
- `apps/api/src/db/schema/{operations,staff,auth}.ts`

**Shared**
- `packages/shared/src/permissions.ts`, `settings.ts`
- Constants in `domain.ts`, `requests.ts` and `billing.ts` become defaults.

**Admin app**
- New `apps/admin/`, including `functions/api/[[path]].ts` (the proxy) and `public/_headers`.

**Member app**
- `apps/member/src/App.tsx`: the `/staff` redirect. Remove `features/staff/` after the move.

**Tests**
- New `apps/api/test/admin-*.test.ts`.
- Update `api.test.ts`, `payments.test.ts`, `access-rules.test.ts` and `safety.test.ts` for the new paths.

## Verification

**Every phase:**
- `npm test` (the PGlite API and database tests) and `npm run typecheck`.
- New tests for:
  - CSRF, wrong content type and missing header being refused
  - a missing or invalid Access token
  - idle and absolute session expiry
  - step-up expiry
  - the TOTP and backup-code lockout
  - the invite being single-use and expiring
  - audit chain tampering being detected
  - audit DELETE being refused, except by retention
  - suspension pausing the plan (plan time restored on unsuspend)
  - a ban stopping re-registration
  - the backup reviewer refused on every owner permission, through the API and in RLS

**Walkthrough** in the in-app browser with the `admin-sandbox` launch config:
1. Invite the backup reviewer and enrol a passkey.
2. Check the reviewer can't open Payments, through the UI and through the API directly.
3. As the owner, approve a payment through the step-up prompt.
4. Suspend and unsuspend a member and check the plan expiry moved forward.
5. Ban a member and try signing up again.
6. Edit a rule and see it take effect.
7. Read the audit log and run the chain check.

**Before launch:** set up Cloudflare Access on staging, and the owner creates the security@ mailbox.

## Progress

### admin-1: Security foundation (API only), 12 November 2026

Branch `feat/admin-panel`, cut from `feat/demo-ui-parity` at `7b49a12` (owner's choice). There are no screens yet; those come in admin-2.

**Built**

- **Admin sign-in** (`apps/api/src/admin/auth.ts`). A second Better-Auth instance at `/api/admin/auth` with:
  - its own derived key
  - `fha.*` cookies (SameSite=Strict)
  - staff only, no sign-up and no password reset
  - "trust this device" refused
- **How a session is opened.** Each session records it in `amr`:
  - passkey
  - password + authenticator code
  - password + backup code
  - `enrolment`: the short session from an invitation, which can only set up two-step login and passkeys

  Sessions last at most 8 hours, end after 30 idle minutes, and are never extended.
- **Invitations** (`apps/api/src/admin/invites.ts`, CLI `npm run staff -w @fh/api -- invite …`).
  - The link works once, for 24 hours, and only its hash is stored.
  - The person chooses their own password, then must set up the authenticator app (with backup codes). The app comes first, so every account has a fallback before it has a passkey.
  - After that they sign in again.
- **Passkeys:** `@better-auth/passkey` with user verification required. A passkey signs in only an active staff member who also has the authenticator app.
- **Step-up:** risky actions need a passkey or code from the last 5 minutes. This covers sign-in settings and the routes marked in `apps/api/src/admin/policy.ts`: payment approve, refund, settlement and delete; payment details; plans and prices; plan grant and revoke; service switches.
- **Lock-outs:**
  - 5 wrong authenticator or backup codes lock the account for 15 minutes and email the owner.
  - 5 wrong passwords lock the address for 15 minutes.
  - Non-staff, and staff who haven't set up two-step login, get the wrong-password answer.
- **Request guard** (`apps/api/src/middleware/admin-session.ts`). Each request needs:
  - Cloudflare Access's signed token (when configured), with its email equal to the signed-in staff member's
  - the `X-FH-Admin: 1` header, and `Sec-Fetch-Site` same-origin
  - the admin origin on every change
  - JSON bodies only

  The member app's CORS no longer covers `/api/admin`.
- **Route policy** (`apps/api/src/admin/policy.ts`, `packages/shared/src/permissions.ts`):
  - Every admin route names one permission. Unlisted routes are refused (`NO_POLICY`).
  - The backup reviewer has documents, reports and their own sign-in only.
  - The existing staff and owner routes are mounted again under `/api/admin/staff` and `/api/admin/owner`. The `/api/v1/staff|owner` routes stay until admin-2.
- **Audit** (migrations `0017_admin_security`, `0018_admin_security_rules`):
  - Every row now records the session, a shortened address (/24 or /48), the browser and the request ID (`X-Request-Id`).
  - Every row is hash-chained to the one before. `app.audit_chain_check()` reports edited, unlinked and forked rows.
  - DELETE and TRUNCATE are refused, except inside the 6-month retention sweep, which leaves a tombstone for each row it removes.
  - Newly audited: sign-ins and failures; wrong codes; step-ups; changes to sign-in settings; invitations; revoke and reset; opening the document, report and payment lists and payment details.
- **Alerts** (`apps/api/src/lib/security-alerts.ts`):
  - **Sent to:** `SECURITY_ALERT_EMAIL`, through the outbox and the existing send job.
  - **When:**
    - a sign-in from a new device
    - a lock-out
    - two-step login, passkey, backup-code or password changes
    - a staff member invited, joining, revoked or reset
    - a payment-details change
- **Better-Auth** upgraded from 1.7.14 to 1.7.21 (API and member app) to match the passkey plugin. Member log-in was checked in the browser against the sandbox afterwards.

**Checks**

```
npm test -w @fh/api          ℹ tests 203  ℹ pass 203  ℹ fail 0   (185 before + 18 in test/admin-auth.test.ts)
npm run typecheck            api, member, website (astro check: 0 errors), shared: clean
npm run test --workspaces    203 + 5 + 9 pass; node --test scripts/text/*.test.mjs pass
npm run build -w @fh/member  built
```

The retention test in `test/safety.test.ts` now also asserts that the chain still checks after the sweep, using tombstones.

**Not covered yet, or for the owner**

- **Passkey sign-in end to end:** the tests have no WebAuthn authenticator, so they check passkey sign-in's gates (not before the authenticator app; an enrolment session only) but not a real passkey ceremony. The admin-2 walkthrough checks one in the browser.
- **Existing staff accounts:** the admin sign-in uses its own key, so authenticator apps set up in the member app don't carry over. Existing staff join the admin site from a new invitation (`invite`).
- **Deleting the newest audit row:** the hash chain can't detect it on its own. The chain check job in admin-3 will record the head hash so this becomes detectable.
- **Neon dev:** migrations 0017 and 0018 have not been applied (only on request).
- **Waiting on the owner:** a Cloudflare Access application for the admin site (`CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`), and the security@ mailbox.

### admin-2: The admin site, 12 November 2026

**Built**

- **The app** (`apps/admin`): Vite + React + react-router + TanStack Query.
  - It reuses the member app's design system and building blocks through the `@/` alias: stylesheets, Radix wrappers, form fields, labels, formatting.
  - Its own code lives under `@admin/`: the API client, sign-in client, queries, shell and screens. Nothing from the member app's sign-in or queries is imported; the built bundle has no `/api/v1` path.
- **Sign-in** (`features/sign-in`): a passkey, or the password then an authenticator or backup code. Turnstile is on the password form.
- **Invitation page** (`features/enrol`, `/invite#token`). The token leaves the address bar at once. Then:
  1. choose a password
  2. set up the authenticator app (QR code, key, backup codes)
  3. add a passkey (recommended), or skip it
  4. sign in again
- **Step-up dialog** (`lib/step-up.tsx`): any `STEP_UP_REQUIRED` answer opens "Confirm it is you". You use a passkey or a code, and the request is sent once more.
- **My security** (`/security`): passkeys (add, remove), new backup codes, change password, signed-in sessions (end one, end the others, sign out everywhere). Every change goes through step-up.
- **The six staff screens moved** from `apps/member/src/features/staff` to `apps/admin/src/features/review` (git history kept): Workspace, Reports, Payments, Plans, Payment details, Service. Their sign-in parts are gone.
- **Hosting files:**
  - `functions/api/admin/[[path]].ts`: a Cloudflare Pages Function that forwards `/api/admin/*` to `API_ORIGIN` and nothing else.
  - `public/_headers`: CSP with `frame-ancestors 'none'`, HSTS, COOP/CORP, a Permissions-Policy allowing only WebAuthn, noindex, `no-store`. The built page also carries the CSP as a meta tag.
  - `public/robots.txt`: Disallow all.
- **API:**
  - The `/api/v1/staff` and `/api/v1/owner` routes are gone; staff work is on `/api/admin` only.
  - The member sign-in gives a staff address the wrong-password answer.
  - `addStaff` (a password someone else typed) and the CLI `add` are gone.
  - The sandbox serves the admin site and prints one invitation link each for the owner and the reviewer.
  - Production start-up wires the admin sign-in and the Access verifier when `ADMIN_URL` and `CF_ACCESS_*` are set.
- **Member app:** `/app/staff` now says staff work is on the admin site. The staff hooks and query keys are gone.
- **Tests:** the seven test files that used staff now get a real admin session (`staffBrowser` in `test/harness.ts`: invite, then password, authenticator and sign-in) and call `/api/admin/...`.

**Checks**

```
npm test                     ℹ tests 203  ℹ pass 203  ℹ fail 0 (API); 5 + 9 script tests pass
npm run typecheck            api, member, website (0 errors), shared, admin (app and Pages function): clean
npm run build -w @fh/admin   built;  npm run build:site  "No problems found."
```

**Browser walkthrough** (launch configs `admin-sandbox-api` :8797, then `admin-sandbox` or `admin-preview` :5191; the in-app browser):

- **Owner:** invitation link → password → QR code and backup codes → code accepted → passkey offered → signed out → signed in with the password and a code → all six owner tabs. Saving payment details worked ("Last changed …"). My security showed the 8-hour end and this browser's session.
- **Backup reviewer:** signed in the same way. Saw only Verification and Reports, with no payment count. `/api/admin/owner/payments` from their browser → 403 `FORBIDDEN`; without the admin header → 403 `ADMIN_HEADER_REQUIRED`. A scripted sign-in without the bot check was refused (`CAPTCHA_REQUIRED`).
- **The production build** (`vite preview`) ran under its CSP with no violations.
- **At 375 px** the header first pushed Sign out off screen; it is now icon-only there, with no sideways scroll.

**Not covered yet, or for the owner**

- **Passkey ceremony:** not done in the browser. The browser pane uses this Mac's own Touch ID, which would have saved a real passkey in the keychain. Only the server side was checked (registration options: site ID = the admin host, user verification required). Try one yourself on staging.
- **Step-up dialog:** not opened in the browser. It only appears 5 minutes after the last check, and the in-memory sandbox can't be aged. The server side is in the tests.
- **Sandbox alerts:** the sandbox runs no jobs, so security alerts are queued but not printed there. Delivery is tested.
- **Visitor address behind the proxy:** the Pages Function passes it as `x-fh-client-ip`, but the API doesn't trust that header yet. Decide it with the real hosts in admin-7 (until then admin rate limits and audit rows see the proxy's address).
- **Still waiting on the owner:** a Cloudflare Pages project for `admin.favoritehearts.com` (with `API_ORIGIN`), the Access application, and the security@ mailbox.

### admin-3: Staff management and the audit trail, 12 November 2026

**Built**

- **Team** (owner only: `apps/api/src/routes/admin/team.ts`, the admin tab *Team*):
  - A list of staff, past and present, showing two-step status, passkeys, sessions and last sign-in.
  - Inviting the backup reviewer gives a one-time link that is shown once, with a copy button. There is at most one backup reviewer, counting open invitations (OWNER-DECISIONS section 10).
  - Withdraw an invitation.
  - *Reset two-step login*: removes the authenticator app, backup codes, passkeys and sessions, and gives a new link.
  - *Remove access*.
  - A staff member's sessions, and *Sign them out everywhere*.
  - Every change needs a reason and step-up, is audited with the request's origin, and emails the security mailbox.
  - The owner's own account, and owner accounts in general, are never changed here (`NOT_YOURSELF`, `OWNER_BY_DEVELOPER`); that stays with the developer (runbook 2).
- **Audit log** (`routes/admin/audit.ts`, the tab *Audit log*; the backup reviewer sees *My activity*):
  - Newest first, 50 at a time, with filters by area, days (Sri Lanka) and who. Staff are shown by name, members only by a short id.
  - The backup reviewer reads only their own actions; row-level security still hides payment rows from them.
  - **CSV export** (owner, step-up, itself audited, at most 10 000 rows): UTF-8 with a byte-order mark, and a leading `= + - @` made inert so a spreadsheet never runs a formula.
- **Chain check** (`lib/audit-chain.ts`; migration `0019_audit_anchor`):
  - `app.audit_chain_check()` plus a new check: the newest hash from the previous check must still exist. Each check is kept in `audit_anchor`.
  - It runs nightly as the job `audit.chain_check` (02:30 Sri Lanka time, after the retention sweep), and on demand with *Check now*.
  - A failure is audited (`audit.chain_broken`) and emails the owner. This closes the admin-1 gap: deleting the newest rows is now caught.
- **List views** (the payment, document and report queues) are logged once per session every 15 minutes, not on every refresh; opening one item is always logged.
- **Runbook:** `docs/ADMIN-RUNBOOK.md` covers:
  - setup: Pages, Access, API settings, the first owner, the backup reviewer
  - a lost device, for staff and for the owner (the break-glass steps)
  - someone leaving
  - what each security email means
  - a failed chain check
  - a suspected break-in
- **The CLI** was already audited and sets `grantedBy` through the invitation since admin-1.

**Checks**

```
npm test                     ℹ tests 212  ℹ pass 212  ℹ fail 0 (API: 203 + 9 in test/admin-team.test.ts); 5 + 9 script tests pass
npm run typecheck            all workspaces clean (astro check: 0 errors)
npm run build -w @fh/admin   built
```

**Browser walkthrough** (`admin-sandbox-api` and `admin-sandbox`), as the owner:

- *Team* listed the owner and the sandbox's open reviewer invitation. *Withdraw* worked, and the invite form appeared.
- Inviting "New Sandbox Reviewer" showed the one-time link with its expiry. It first appeared above the fold, so it now scrolls into view and takes focus.
- *Audit log* listed the 11 entries with names, and *Check now* answered "All 11 entries check out".
- The repeated queue-view entries that the walkthrough showed led to the once-per-15-minutes rule.

**Not covered yet**

- **CSV export in the browser:** not clicked, because it saves a file to this Mac. It is covered in `admin-team.test.ts`.
- **The reviewer's *My activity* tab:** not opened in the browser. The server side is in the tests.
- **Migrations 0017–0019** have not been applied to Neon (only on request).

### admin-4: Members and moderation, 12 November 2026

**Built**

- **Members** (both roles; `apps/api/src/routes/admin/members.ts`, the tab *Members*):
  - **Search:** by name, email, phone, account id, or profile name or id, plus payment reference for the owner only. Staff accounts never appear.
  - **The member page:** account, profiles (their own and those they manage), identity checks, reports made and received, sessions, blocks, and their earlier dismissed reports. The owner also sees plans and payments; the backup reviewer sees neither.
  - **Contacts** are masked until revealed one at a time.
  - **Logged:** every search (only its length and result count, never the words typed), every member opened and every reveal.
- **Suspension** (decision A5; `app.suspend_account`, `app.unsuspend_account`, `app.suspend_profile`, `app.unsuspend_profile` in migration `0021`):
  - **What it does:** the profile's status becomes `suspended`. It is gone from Discover and from connections, and members can't edit it. The member gets `ACCOUNT_SUSPENDED` on every request.
  - **What stays:** connections and requests stay on record.
  - **Lifting it:** the profile returns to its previous status, and a `replace` plan event moves the plan's end forward by the suspended time (`suspension_lifted`).
  - **Which profiles go with an account:** those where it is the candidate, or that it created before any candidate joined. These come back only with the account (`ACCOUNT_SUSPENDED` if you try to lift one alone). A profile can also be suspended on its own.
  - **Step-up and reason:** both needed every time.
- **Ban** (decision A6, owner only, step-up, typed `BAN`):
  - In one transaction it suspends the account and then runs the member's own deletion rules (`app.delete_account`).
  - **Deleted now:** the profiles. A profile whose candidate joined passes to the candidate.
  - **Kept for the 6-month retention period:** payments and reports, plus the scrambled email and phone, marked banned.
  - **Result:** signing up again with them gives `ADDRESS_BANNED`.
- **Other member actions:**
  - *Sign out everywhere* ends all member-app sessions.
  - *Change the profile limit* (owner, step-up) sets 1 to 10, for section 5.
- **Content** (`routes/admin/moderation.ts`, the tab *Photos*):
  - **The photo queue:** photos with open reports, or all hidden ones, each shown from a short-lived link to the original. Opening it is logged once per session every 15 minutes.
  - **Hide:** `photo.staff_hidden_at` keeps a photo hidden whatever its reports say; `app.apply_moderation` now honours it.
  - **Restore** (photo, or a profile hidden by reports): `app.restore_content` dismisses the open reports with the staff note and shows the content again, unless a report about it was upheld.
- **Migrations:**
  - `0020_member_moderation` adds the suspension columns (account and profile) and `photo.staff_hidden_at`.
  - `0021_member_moderation_rules` adds the functions. The internal helpers can't be called by the API role.
- **Shared reason dialog:** `components/reason-action.tsx`, with an optional typed confirmation word, used by Team, Members and Photos.

**Checks**

```
npm test                     ℹ tests 220  ℹ pass 220  ℹ fail 0 (API: 212 + 8 in test/admin-members.test.ts); script tests pass
npm run typecheck            all workspaces clean
npm run build -w @fh/admin   built
```

The tests cover:

- search and masking
- the backup reviewer seeing no payments or plans
- the reveal being logged
- a suspension: hidden, member stopped, connection kept, lifted after 3 days with the plan end moved by 3.00 days
- profile-only suspension
- step-up being required
- the photo queue and its original-photo link
- restore dismissing reports
- staff hide
- a profile auto-hidden by a serious report, then restored
- the owner-only profile limit
- a ban: account deleted, hashes banned until about 6 months, sign-up refused, audited
- signing a member out

**Browser walkthrough** (sandbox, as the owner):

- Search "amal" → the member page showed masked email and phone, the profile with its plan end, and the identity check.
- *Suspend* with a reason → the account and its profile showed suspended "(with the account)", and *Lift the suspension* appeared.
- Lifting it → the profile was Published again.
- *Photos* showed its empty state; the sandbox has no reported photos.

**Notes**

- **Danger buttons:** the design system's "destructive" button looks like the normal one (the demo has no red button). Risky actions rely on the dialog wording, the reason, step-up and, for a ban, typing BAN.
- **Tabs:** ten tabs now wrap to two rows on a laptop. The admin-5 dashboard is the place to group them.
- **Neon:** migrations 0017–0021 have not been applied (only on request).

### admin-5: Overview, emails and system, 12 November 2026

**Built**

- **Overview** (the new landing screen; `GET /api/admin/overview`):
  - **Tiles** (each opens its screen), each with its count and how long the oldest item has waited:
    - identity documents
    - open reports
    - profiles hidden by reports
    - photos hidden by reports
    - payment proofs (owner only)
  - **The 48-hour promise:** documents and payments past it turn red, with a warning suggesting a pause in Settings.
  - **Service switches** that are on, with their reasons, plus the number of suspended accounts.
  - **For the owner:**
    - *Problems*: failed emails, file deletions being retried, failed job runs today, missing migrations.
    - The last audit check.
    - The last 10 security alerts.
- **Emails** (owner; `/api/admin/messages`):
  - The outbox by status (failed, waiting, sent, stopped). Members are shown by name and masked address, the security mailbox as itself; message contents are never shown.
  - *Send again* (failed or stopped) and *Stop* (waiting or failed); both are audited.
- **System** (owner; `/api/admin/system`):
  - Migrations applied against expected.
  - Each background job: what it does, when it runs, its last run and counts, its last failure and error, and runs and failures in the last day.
  - File deletions waiting and failing (bucket, attempts, error; never the file key).
  - The audit check.
- **Job runs:** every pg-boss job now runs through `recordRun` (`apps/api/src/jobs/runs.ts`). This writes `job_run` (migration `0022_job_runs`), keeping counts only, and still rethrows so pg-boss marks a failed run failed. The retention sweep prunes runs older than 30 days.
- **Tabs:** the ten tabs became six groups, *Overview, Review, Members, Money, Settings, Records*, with second-row tabs where a group has several screens. The backup reviewer sees Overview, Review, Members and Records → My activity. The old counter row is gone; the Overview replaces it, so the workspace no longer loads three lists just to count them.

**Checks**

```
npm test                     ℹ tests 224  ℹ pass 224  ℹ fail 0 (API: 220 + 4 in test/admin-operations.test.ts); script tests pass
npm run typecheck            all workspaces clean
npm run build -w @fh/admin   built
```

**Browser walkthrough** (sandbox, as the owner):

- Six tabs fit on one line.
- The Overview tiles showed "Nothing waiting". *Problems* was clear.
- The latest alerts listed new device sign-in, two-step login changed, staff joined and two staff invited.
- *Records → System*: "All 23 migrations are in place", each job "not run yet" (the sandbox runs no jobs).
- *Records → Emails → Waiting* listed the security alerts to the sandbox mailbox, each with *Stop*.
- At 375 px the tabs wrap with no sideways scroll.

**Not covered yet**

- **Real job runs:** the sandbox runs no jobs, so job runs were only checked in the tests.
- **Neon:** migrations 0017–0022 have not been applied (only on request).

### admin-6: Editable rules, 12 November 2026

**Built**

- **The rules** (`packages/shared/src/settings.ts`): eight rules, each with bounds, the decided default, the decision it comes from, and the text placeholder it fills.

  | Rule | Default | Bounds |
  |---|---|---|
  | Wait before asking the same profile again | 7 days | 1–60 |
  | Saved profiles without a plan | 20 | 5–100 |
  | Photos per profile | 5 | 1–5 (the profile has five photo places) |
  | Reports that hide content: serious categories | 1 | 1–5 |
  | Reports that hide content: other categories | 3 | 2–10 |
  | Renewal opens before the plan ends | 7 days | 1–30 |
  | Access while a renewal waits for review | 3 days | 0–14 |
  | Profiles a manager can run (new accounts) | 3 | 1–10 |

- **Database** (migrations `0023_platform_settings`, `0024_platform_setting_rules`):
  - `platform_setting` is seeded with the defaults. Anyone may read it; only the owner updates it, naming themselves, under row-level security.
  - `app.setting_int(key, fallback)` replaces the numbers that were written into the rules: `app.pair_cooldown_until`, `app.report_threshold_met` (both thresholds now count different members), `app.has_active_entitlement` (grace), `app.plan_change` (window), `app.shortlist_add`, the manager-limit trigger and insert policy, and the default of `member_account.max_managed_profiles`.
  - The history is in the audit trail (`setting.changed` with before and after), not a separate table, so it is hash-chained like everything else.
- **API** (`apps/api/src/lib/rules.ts`):
  - Live values are read at most every 30 seconds per database and are on every request (`c.var.rules`).
  - They are filled into the text placeholders (`applyRulesToTexts`), so error messages and emails name the current number.
  - Photo uploads and the shortlist limit use them; the plan grace end is now computed in SQL from the live rule.
  - `GET /api/v1/rules` is public.
- **Member app:**
  - `useRules()` loads the live values once and fills the texts; the photo count, the profile page's photo line, the plan-ending notice and the shortlist page follow them.
  - The manager limit on Home and the new-profile page is now the account's own (`/me` gives `memberAccount.maxManagedProfiles`). This also fixes admin-4's raised limits not showing in the app.
- **Admin site:**
  - *Settings → Rules*: each rule with what it does, its source, the live value and the decided one, a new value within its bounds and a reason, and *Back to the decided value*. The changes list shows who changed what, when and why.
  - `PUT /api/admin/settings/:key` is owner-only, needs step-up and is audited.

**Checks**

```
npm test                     ℹ tests 231  ℹ pass 231  ℹ fail 0 (API: 224 + 7 in test/admin-rules.test.ts); script tests pass
npm run typecheck            all workspaces clean
npm run build -w @fh/admin   built;  npm run build:site  "No problems found."
```

All earlier tests pass unchanged with the rules read live, so at the defaults the database behaves as before. The new tests change each rule and check its effect:

- **Shortlist:** 5 → the 6th save is refused, the texts say 5, and the change is audited before and after.
- **Photos:** 1 → the 2nd upload is refused, and 6 is refused as out of bounds.
- **Other reports:** 2 → a profile is hidden at the second reporter.
- **Request wait:** 1 day → a pair can ask again after 2 days.
- **Manager limit:** 4 → new accounts get 4 and existing ones keep 3.
- **Renewal window and grace:** read by the SQL rules.
- **Access:** only the owner, within bounds, with a reason and step-up.

**Browser walkthrough** (sandbox):

- As the owner, *Settings → Rules* listed the eight rules as decided. Changing "Saved profiles without a plan" to 25, with a reason, showed "now 25 profiles", and the change list showed 20 → 25 by Sandbox Owner.
- `GET /api/v1/rules` then answered 25, and the member app's *Shortlist* said "0 of 25 saved" (launch config `admin-sandbox-member`, :5185).

**Not covered yet, or for the owner**

- **The public website** (Astro) is built ahead of time, so its pages still name the decided values until it is rebuilt. The Rules screen says so.
- **Other running API processes** pick up a change within 30 seconds; the database rules use it at once.
- **Neon:** migrations 0017–0024 have not been applied (only on request).

### admin-7: Hardening, 12 November 2026

**Built**

- **The route-by-role matrix** (`apps/api/test/admin-matrix.test.ts`):
  - Every admin route (61) is called by a visitor, a member's browser, a member session with the admin header, an invitation's setup session, revoked staff, the backup reviewer and the owner. Each role reaches exactly what its permissions name.
  - The app's own route table must match the policy, so a route can't go live without a permission.
  - Owner-path routes are never the backup reviewer's.
  - Every flagged route refuses a stale step-up.
- **The visitor's address behind the proxy:**
  - `x-fh-client-ip` is trusted only after Cloudflare Access has verified the request.
  - It then replaces `CLIENT_IP_HEADER` for rate limits, sessions and audit rows.
  - Without Access it is ignored.
- **Authenticator codes work once:** `config.adminCodeReplayGuard` keeps a used code spent for 120 seconds, at sign-in and at step-up alike.
- **Trusted Types:** the admin CSP now has `require-trusted-types-for 'script'`.
  - A default policy (`apps/admin/src/lib/trusted-types.ts`, loaded first by `src/boot.ts`) allows script URLs only from `challenges.cloudflare.com` and never turns a string into code.
  - Zod runs jitless, so nothing probes eval.
  - In the built site: the Turnstile widget loads, sign-in works, and the console is clean.
- **Security review** of the whole admin diff (summary in `docs/ADMIN-SECURITY-CHECKLIST.md`).
  - It found nothing high-severity, and one medium-severity issue: removing a staff member didn't withdraw a reset or invitation link made earlier, and accepting it restored their access.
  - **The fix:** `revokeStaff` withdraws open links, and `/staff-invite/accept` refuses to reinstate an account removed after the link was made. Tested.
- **Docs:**
  - `docs/ADMIN-SECURITY-CHECKLIST.md`: the OWASP ASVS level-2 checklist, with what is open and accepted, and the pack for the independent reviewer.
  - `docs/ARCHITECTURE.md`: the Staff section rewritten for the admin site.
  - `docs/OWNER-DECISIONS.md` section 10: decisions A1–A9 and the editable rules.

**Checks**

```
npm test                     ℹ tests 240  ℹ pass 240  ℹ fail 0 (API); 5 + 9 script tests pass
npm run typecheck            all workspaces clean
npm run build -w @fh/admin   built;  npm run build:site  "No problems found."
```

**For the owner before launch**

1. **Create the accounts:**
   - the Cloudflare Pages project for `admin.favoritehearts.com`, with `API_ORIGIN`
   - the Access application
   - the security@ mailbox
   - Turnstile keys for the admin host
2. **Set the API settings:** `ADMIN_URL`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `SECURITY_ALERT_EMAIL`.
3. **Apply migrations 0017–0024:** staging first, then production.
4. **Invite the first owner** (`npm run staff -w @fh/api -- invite …`) and try a passkey on a real device.
5. **Independent review:** hand the reviewer pack in `docs/ADMIN-SECURITY-CHECKLIST.md` to the independent security reviewer.
