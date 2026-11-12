# Favorite Hearts: Admin Site Security Checklist

Phase admin-7 of [ADMIN-PANEL-PLAN.md](ADMIN-PANEL-PLAN.md), 12 November 2026. The admin site's controls are checked here against OWASP ASVS 4.0 level 2, the chapters that apply to a staff console.

- **Done** means the control is built and a test or a browser check shows it.
- **Owner** means it waits on an account or setting only the owner can create.
- **Open** means it is accepted for now, with the reason.

It ends with the pack for the independent security reviewer (the owner's first budget priority, OWNER-DECISIONS Part 2).

## V1 Architecture

| Control | Status | Where |
|---|---|---|
| Staff tools separated from the member app (own origin, own sign-in, own cookie) | Done | `apps/admin`, `src/admin/auth.ts`; tested: member and admin sessions never cross (`test/admin-auth.test.ts`) |
| A gate in front of the whole site, checked again by the API | Done in code; **Owner** to create the Access application | Cloudflare Access; `src/admin/access.ts`; production refuses to start with `ADMIN_URL` and no Access settings (`src/env.ts`) |
| Authorization decided on the server, twice (route policy, then the database) | Done | `src/admin/policy.ts` (default deny), `requireStaff`, row-level security and `app.*` functions |

## V2 Authentication

| Control | Status | Where |
|---|---|---|
| No self-registration; accounts only from a one-time, 24-hour invitation | Done | `src/admin/invites.ts`; Better-Auth sign-up disabled |
| The person chooses their own password, 12 to 128 characters | Done | invitation accept; `STAFF_MIN_PASSWORD_LENGTH` |
| Multi-factor required before any staff power | Done | enrolment-only session; `amr` must be passkey, totp or backup_code |
| Phishing-resistant factor available (passkey, user verification required) | Done (server); the browser ceremony is not yet tried on a real device | `@better-auth/passkey`, `rpID` = admin host |
| Authenticator codes work once | Done | `config.adminCodeReplayGuard`; test "an authenticator code works once" |
| Lock-out after 5 wrong codes (15 min), 5 wrong passwords per address (15 min) | Done | Better-Auth account lock-out; `admin-login-fail` counter |
| Bot check on the password form | Done; **Owner**: production keys | Turnstile on `/api/admin/auth/sign-in/email` |
| No "trust this device" | Done | refused in the before hook |
| Recovery without a backdoor | Done | backup codes and second passkey; owner reset only by the developer from the CLI, audited and alerted (runbook section 2) |
| Same answer for "not staff" and "wrong password" | Done | admin and member sign-in |

## V3 Session management

| Control | Status | Where |
|---|---|---|
| Cookies host-only, `Secure`, `HttpOnly`, `SameSite=Strict`, own prefix | Done | `advanced` in `src/admin/auth.ts` (Secure on https) |
| Absolute limit 8 hours, idle limit 30 minutes, no sliding renewal | Done | session config; `loadAdminSession`; tests |
| Re-authentication for risky actions (5 minutes) | Done | `requireStepUp` on every flagged route; matrix test checks all of them |
| Sessions end at once when access is removed or two-step login is reset | Done | `revokeStaff`, `resetTwoFactor`; `loadAdminSession` re-reads the staff row on every request |
| Removing access also withdraws open invitation links, and a link made before a removal cannot undo it | Done (found by the admin-7 review) | `revokeStaff`, `/staff-invite/accept`; test "removing access also closes old links" |
| A person sees and ends their own sessions; the owner can end a reviewer's | Done | *My security*, *Team → Sessions* |

## V4 Access control

| Control | Status | Where |
|---|---|---|
| Default deny: a route without a permission is refused | Done | `adminPolicy` (`NO_POLICY`); the matrix test compares the app's route table with the policy |
| Least privilege: the backup reviewer never reaches payments, plans, prices, team, rules, emails or system | Done | `PERMISSIONS`; matrix test; row-level security on payment rows |
| Every route tested against visitor, member, forged member session, enrolment session, revoked staff, reviewer, owner | Done | `test/admin-matrix.test.ts` (61 routes × 7 callers) |
| Contacts masked until revealed one at a time; every look logged | Done | `routes/admin/members.ts` |

## V5 Validation and encoding

| Control | Status | Where |
|---|---|---|
| JSON only on changes; bodies validated with Zod | Done | `adminRequestGuard` (415 otherwise); route schemas |
| SQL only through parameters (Drizzle `sql` template, no string building) | Done | all admin routes |
| CSV export cannot carry a spreadsheet formula | Done | `cell()` in `routes/admin/audit.ts`; test |
| No HTML from data; React escapes output; Trusted Types on | Done | CSP `require-trusted-types-for 'script'` and the default policy (`apps/admin/src/lib/trusted-types.ts`), checked in the built site with the bot check |

## V7 Logging

| Control | Status | Where |
|---|---|---|
| Who, what, when, why, from where (session, short address, browser, request id) | Done | `lib/audit.ts`, migration 0017 |
| Tamper-evident: hash chain, delete and truncate refused, tombstones, nightly check of the newest entries | Done | migrations 0018–0019, `lib/audit-chain.ts`, job `audit.chain_check` |
| No secrets or document contents in logs or alerts | Done | metadata reviewed; alert template has facts only; search logs only its length |
| Alerts for sign-in from a new device, lock-outs, staff and sign-in changes, payment-detail changes, a failed chain check | Done; **Owner**: create the mailbox | `lib/security-alerts.ts` |

## V8 Data protection

| Control | Status | Where |
|---|---|---|
| `Cache-Control: no-store` on every API answer and the admin pages | Done | `app.ts`; `_headers` |
| Documents and receipts only by 120-second signed links, each look logged | Done | existing routes, reused |
| The backup reviewer never sees payments or plans on a member page | Done | `isOwner` checks; test |

## V9 Communications

| Control | Status | Where |
|---|---|---|
| HTTPS only, HSTS | Done in config; **Owner**: domain on Cloudflare | `_headers`, API `secureHeaders` |

## V13 API

| Control | Status | Where |
|---|---|---|
| Cross-site requests refused: `X-FH-Admin`, admin `Origin` on changes, `Sec-Fetch-Site` same-origin, no CORS for `/api/admin` | Done | `adminRequestGuard`; tests |
| The proxy forwards `/api/admin/*` only, to a fixed origin | Done | `functions/api/admin/[[path]].ts` |
| The visitor's address from the proxy trusted only after Access verified the request | Done | `adminRequestGuard`; test |

## V14 Configuration

| Control | Status | Where |
|---|---|---|
| Strict CSP (no inline script, `connect-src 'self'`, `frame-ancestors 'none'`, Trusted Types), COOP/CORP, Permissions-Policy, noindex | Done | `apps/admin/public/_headers`, `vite.config.ts` |
| Production refuses unsafe settings (no Access with `ADMIN_URL`, admin origin in `ALLOWED_ORIGINS`) | Done | `src/env.ts` |

## Security review in admin-7

On 12 November 2026 the whole admin diff since `7b49a12` was reviewed for exploitable flaws. It covered:

- the route policy and route table
- member and admin sessions
- the Better-Auth admin endpoints and enrolment sessions
- Cloudflare Access and the proxy
- the ban flow
- the SECURITY DEFINER functions
- SQL injection
- the CSV export and alert emails
- the admin client

It found nothing high-severity. One medium-severity issue was found: removing a staff member left an invitation or reset link made before the removal usable, and accepting it restored their access, if Cloudflare Access still let them in. It is fixed as above.

## Open, accepted for now

- **Passkey ceremony:** not tried on a real device yet; the browser pane uses the Mac's real keychain. Try it on staging.
- **The session token in sign-in answers:** Better-Auth returns it in `get-session` and sign-in JSON. It is only usable with the signature in the `HttpOnly` cookie, and the CSP and Trusted Types stop scripts that could read the JSON.
- **One owner account:** the owner is the only payment approver (OWNER-DECISIONS Part 2). That is accepted as a business risk, not a technical gap.
- **Migrations 0017–0024:** not applied to Neon dev, staging or production yet (only on the owner's request).

## For the independent security reviewer

**Scope:** the admin site and its API: `apps/admin`, `apps/api/src/admin`, `apps/api/src/middleware/admin-session.ts`, `apps/api/src/routes/admin`, migrations `0017`–`0024`, plus how the member app and the admin site are kept apart (`apps/api/src/auth.ts`, `apps/api/src/middleware/session.ts`).

**To run it:**

```bash
npm run sandbox -w @fh/api
```

Then start the admin site:

```bash
API_ORIGIN=http://127.0.0.1:8788 npm run dev -w @fh/admin
```

The sandbox prints one invitation link each for an owner and a backup reviewer. Use them to make both accounts. The tests run with `npm test -w @fh/api`; the role matrix is `test/admin-matrix.test.ts`.

**Please try especially:**

1. **Reaching staff powers without a staff session:**
   - with a member session
   - with an invitation's setup session
   - with a revoked account
   - with a password-only session
   - with the API host called directly, without Cloudflare Access
2. **The backup reviewer reaching anything about payments, plans, prices, staff or rules**, through the API or by changing requests.
3. **Getting round step-up:** an old session, the passkey path, or replaying a code.
4. **Cross-site requests:** forms, `fetch` from another origin, a member-app XSS used against the admin site.
5. **Editing or removing audit entries without the chain check noticing**, with database access short of superuser.
6. **The ban and suspension functions:** someone other than staff calling them, or a ban hitting a staff account.
7. **The Pages proxy:** reaching anything other than `/api/admin`, and spoofing the visitor's address.
8. **Anything in the CSV export or alerts that leaks more than it should.**

**Accounts the owner must create first:** the Cloudflare Access application for staging, the security@ mailbox, and Turnstile keys for the admin host.
