# Favorite Hearts: Admin Site Runbook

For the owner and the developer. It covers setting up the admin site, the first sign-in, a lost phone, a staff member leaving, the security emails, and an audit check that fails. The design behind it is in [ADMIN-PANEL-PLAN.md](ADMIN-PANEL-PLAN.md).

Three rules hold throughout:

- Staff never ask anyone for a password or a code, and nobody else ever knows yours.
- Invitation links and backup codes are given in person or by private message, never through a shared inbox or WhatsApp group.
- Write down every unusual step you take here (what, when, why). The audit trail records the admin site's own actions, but not what happens outside it.

## 1. Setting up (once, per environment)

The steps below are for staging first, then production. Every account belongs to the owner, and the developer is added as a collaborator (OWNER-DECISIONS, Part 2).

### 1.1 Cloudflare Pages: the admin site

1. **Create the project.** In Cloudflare: *Workers & Pages → Create → Pages → Connect to Git* with this repository.
   - Root directory: `apps/admin`
   - Build command: `npm run build`
   - Output directory: `dist`
   - Build variable `VITE_TURNSTILE_SITE_KEY`: the site key of a Turnstile widget that lists the admin host.
2. **Set the API address.** *Settings → Variables*: add `API_ORIGIN = https://api.favoritehearts.com` (your API's address, no path). The function in `functions/api/admin/` forwards only `/api/admin/*` to it.
3. **Add the domain.** *Custom domains*: add `admin.favoritehearts.com`. If the domain's DNS is on Cloudflare, the record and the certificate are made for you. Both are free.

### 1.2 Cloudflare Access: the lock on the door

1. **Create the application.** *Zero Trust → Access → Applications → Add → Self-hosted*.
   - Domain: `admin.favoritehearts.com` (the whole site, including `/api/admin`).
   - Policy *Allow*, with *Emails*: the owner's staff email and the backup reviewer's, nothing else.
   - Login method: *One-time PIN* (a code sent to that email).
   - Session duration: 24 hours.
   - The free plan covers up to 50 people.
2. **Copy two values for the API.** These are the *team domain* (for example `favoritehearts.cloudflareaccess.com`) and the application's *Audience (AUD) tag*.
3. **When the backup reviewer changes,** change the email in this policy too.

### 1.3 The API's settings

In the API host's environment (see `apps/api/.env.example`):

| Setting | Value |
|---|---|
| `ADMIN_URL` | `https://admin.favoritehearts.com` |
| `CF_ACCESS_TEAM_DOMAIN` | the team domain from 1.2 |
| `CF_ACCESS_AUD` | the audience tag from 1.2 |
| `SECURITY_ALERT_EMAIL` | the dedicated mailbox, e.g. `security@favoritehearts.com`, with two-step login on that mailbox |

- In production the API refuses to start with `ADMIN_URL` but without the two Access settings.
- `ALLOWED_ORIGINS` must **not** include the admin site: the admin site never uses CORS.
- Apply the database migrations, then restart the API.

**The visitor's address.** Behind the Pages proxy, the API sees the proxy, not the visitor. The proxy sends the visitor's address in `x-fh-client-ip`. Until the API trusts that header for admin requests (phase admin-7), the admin site's rate limits and audit rows show the proxy's network.

### 1.4 The first owner

1. The developer makes the link:

   ```bash
   npm run staff -w @fh/api -- invite --email owner@favoritehearts.com --name "Owner Name" --role owner
   ```

   It prints a link that works once, for 24 hours. Give it to the owner directly.
2. The owner opens it on their own laptop:
   1. **Password.** Choose a password (12 characters or more).
   2. **Authenticator app.** Scan the QR code with an authenticator app on the phone.
   3. **Backup codes.** Save the 10 backup codes, printed or in a password manager, kept away from the phone.
   4. **Passkey.** Add a passkey on the laptop.
3. **Sign in again.** Use the passkey (or the password and a code). In *My security*, add a passkey on a second device too. Two passkeys, the authenticator app and the backup codes mean no single lost device locks you out.

### 1.5 The backup reviewer

1. In *Team*, *Invite the backup reviewer* with their name and email. That email must not be a member account.
2. Copy the link and give it to them directly. They set up the same way as in 1.4, step 2.
3. Before they start: they sign the confidentiality agreement (OWNER-DECISIONS section 10), and their email is in the Access policy (1.2).

There is one backup reviewer at a time. To change who it is, remove the current one first.

## 2. Lost phone or passkey

**A staff member lost one device.**

1. They sign in with another passkey, or with a backup code ("Lost your phone? Use a backup code").
2. In *My security* they remove the lost device's passkey and make new backup codes. Each is one click plus a confirm.
3. If the phone with the authenticator app is gone, see "Lost everything" below.

**The backup reviewer lost everything (or the phone was stolen).** The owner, in *Team*:

1. *Reset two-step login*, with a reason. Their authenticator app, backup codes, passkeys and sessions all stop working.
2. You get a new invitation link. Give it to them directly; on it they choose a new password and set everything up again.

**The owner lost everything.** This is the last resort (break-glass). The admin site cannot reset the owner, by design: there is no backdoor.

1. **Confirm who it is.** The developer and the owner meet, or talk on a video call where the developer recognises the owner. Never act on an email or chat alone.
2. **Reset.** The developer runs, against the database:

   ```bash
   npm run staff -w @fh/api -- reset-2fa --email owner@favoritehearts.com
   ```

   ```bash
   npm run staff -w @fh/api -- invite --email owner@favoritehearts.com --name "Owner Name" --role owner
   ```

   Both are written to the audit trail and email the security mailbox.
3. **Set up again.** The owner uses the new link as in 1.4.
4. **Check the trail.** The owner looks through the audit log for anything since the device was lost.

## 3. Someone leaves

The same day:

1. **Remove access.** In *Team*, *Remove access*, with a reason. Their sessions end at once.
2. **Close the door.** Remove their email from the Cloudflare Access policy (1.2).
3. **Change shared secrets.** Change any shared password they knew. There should be none, but check bank portals, the WhatsApp Business app and the domain registrar.
4. **Check their activity.** Look through their last weeks in the *Audit log* (filter *Who*, or the *Staff sign-in and accounts* area).

## 4. Security emails

Each one goes to `SECURITY_ALERT_EMAIL`. Ask yourself whether you expected it.

| Email | Expected when | If not expected |
|---|---|---|
| New device sign-in | You or the backup reviewer used a new browser or network | Sign that person out everywhere (*Team → Sessions*), reset their two-step login, check the audit log |
| Staff account locked | Someone mistyped codes 5 times | The account unlocks after 15 minutes. If nobody was typing, someone has the password: reset it |
| Two-step login / passkey / backup codes / password changed | Someone changed their own sign-in in *My security* | Reset that person's two-step login and check the audit log |
| Someone invited / joined / removed / reset | The owner did it in *Team* | Check the audit log for who did it; if it wasn't the owner, treat it as a break-in (section 6) |
| Sessions ended | The owner signed someone out | As above |
| Payment details changed | The owner edited the bank, Wise or PayPal details | **Urgent**: members may pay a stranger. Switch the channel off (*Payment details*), restore the right details, then section 6 |
| Audit trail does not check out | Never | Section 5 |

## 5. The audit check does not pass

The trail is checked every night at 02:30 Sri Lanka time; *Audit log → Check now* runs it on demand. "Does not check out" means:

- an entry was changed, or
- an entry was removed outside the 6-month retention sweep, or
- the newest entries from the last check are gone.

None of these happen through the API or the admin site. Someone with direct database access did it.

1. **Change nothing.** Don't edit or delete anything in the database, and don't restore a backup yet.
2. **Record the result.** Take a screenshot of the result and note the entry numbers it lists.
3. **Export the evidence.** In the *Audit log*, export the trail for the last weeks.
4. **Protect the database.** The developer:
   - rotates the database passwords and the API's `DATABASE_URL`
   - checks the Neon project's members and its recent operations
   - compares with a backup from before the first bad entry
5. **Treat it as a break-in** (section 6).

## 6. If you think the admin site was broken into

1. **Remove the person.** Remove them from the Cloudflare Access policy. This stops them reaching the admin site at all.
2. **End sessions and reset.** In *Team*, sign everyone else out and reset their two-step login. The owner changes their own password in *My security*, then signs out everywhere.
3. **Pause the service** if needed. In *Service*, pause sign-ups and document submissions while you look.
4. **Rotate the keys.** The developer rotates `BETTER_AUTH_SECRET`. This signs everyone out, members too, and makes old invitation links and codes useless.
5. **Check what happened.** Go through the audit log for:
   - payments approved or refunded
   - payment details changed
   - plans granted
   - documents or receipts opened
6. **Get legal advice.** Ask the lawyer about telling members and the authorities (OWNER-DECISIONS: legal review).
