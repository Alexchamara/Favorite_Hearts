# Favorite Hearts

Sri Lankan matrimony platform. **Status: pre-production scaffold** — nothing here is a live service yet.

Read first: [`docs/OWNER-DECISIONS.md`](docs/OWNER-DECISIONS.md) (business rules — overrides the demo),
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/BUILD-PROGRESS.md`](docs/BUILD-PROGRESS.md),
and the developer specification [`docs/Favorite-Hearts.pdf`](docs/Favorite-Hearts.pdf).

## Layout

```
apps/website/      public site — Astro, static pages            http://localhost:4321
apps/member/       member app — Vite + React + TS (+ Tailwind, Radix, TanStack Query, Zod)   :5173/app/
apps/api/          API — Hono on Node, Better-Auth, Drizzle/Neon, R2 + sharp, pg-boss          :8787
packages/shared/   Zod schemas and constants shared by all apps
docs/              decisions, architecture, progress, spec
reference/         original demo — read-only, never deployed
```

## Requirements

Node 22.22 or newer (`nvm use`; the website's Astro 7 needs it), npm 10+. Accounts (owner-owned, developer as collaborator):
Neon, Resend, Cloudflare (R2 + Pages), Fly.io or Railway, GitHub.

## Getting started

```sh
npm install
cp apps/api/.env.example apps/api/.env              # Neon dev branch URLs, Resend key, auth secret
cp apps/member/.env.example apps/member/.env.local

npm run db:generate      # create SQL migrations from the Drizzle schema (first time)
npm run db:migrate       # apply them to the Neon database in DATABASE_URL_DIRECT
npm run dev              # starts api :8787, member app :5173, website :4321
```

Open **http://localhost:4321** — the website forwards `/app/` to the member app and
`/api/` to the API, so Join buttons and sign-in work from that one address (as in production).

To try the member and staff screens without Neon, Resend, SMS or R2, run `npm run dev:sandbox` and open
**http://localhost:5174/app/**. It runs the real API on an in-memory database. Sign-in codes and invitation links
print in that terminal, including one invitation link each for the sandbox owner and backup reviewer on the admin site
(start it with `API_ORIGIN=http://127.0.0.1:8788 npm run dev -w @fh/admin`, http://localhost:5190; each link works
once, and there the person chooses a password and sets up an authenticator app); nothing is sent, and everything is gone when it
stops. It can run beside `npm run dev`. Four synthetic test members (verified and published, `@sandbox.test`) are
ready to sign in, and a test plan can be granted to any profile with
`curl -X POST http://127.0.0.1:8788/sandbox/plans -H 'content-type: application/json' -d '{"profileId":"…"}'`.
That is a shortcut: buying a plan for real needs the owner (`owner@sandbox.test`) to enter payment details first, as
nothing is pre-filled. To try the Turnstile widget too, start it with Cloudflare's public test keys:
`TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA` for the sandbox API and
`VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA` for the member app. The API is not reloaded on code changes:
restart the sandbox after pulling.

Test data in your development database (Neon dev, never production): `npm run seed:dev -- --inbox you@gmail.com` adds
ten synthetic candidates and a family manager. Each uses a plus-address of that inbox (you+fh-seed-amaya@gmail.com …),
so every sign-in code arrives there. They cover published members with and without plans, one abroad, one managed by
her mother (sign in as Sunethra), a half-filled draft (Dilan), a document waiting for review with sample photos
(Hiruni), a rejected one (Sahan), a reported profile (Tharushi) and a paused one (Chamod). Running it again changes
nothing. Staff accounts are on the admin site (`apps/admin`, docs/ADMIN-PANEL-PLAN.md): set `ADMIN_URL` in
`apps/api/.env`, run `npm run staff -w @fh/api -- invite --email you@example.com --name "Your Name" --role owner`, and
open the printed link (it works once, for 24 hours).

### Public development addresses (Cloudflare tunnel)

During development, app., api., admin., www. and favoritehearts.com reach the servers on this Mac through the
Cloudflare tunnel `favorite-hearts-api` (hostnames and ports in `~/.cloudflared/config.yml`). Cloudflare answers
**530** when no tunnel is connected, and **502** when the tunnel is up but the local server behind it is not. The
member app then shows "We cannot reach Favorite Hearts right now".

- `npm run tunnel:install` runs the tunnel as a macOS login service. It starts at login and restarts whenever it
  stops, so you no longer start `cloudflared tunnel run` by hand. Run it again after `brew upgrade cloudflared`.
- `npm run tunnel:check` checks each link in turn: the service, Cloudflare, each local server (`npm run dev`; the admin
  site is `npm run dev -w @fh/admin`) and the database's migrations. A database missing migrations answers every
  signed-in request with a **500** until `npm run db:migrate` is run.
- `npm run tunnel:logs` shows the latest log lines, and `npm run tunnel:uninstall` stops and removes the service.
- `npm run dev` prints a one-line warning when no tunnel is running.

While this Mac is asleep or offline, these addresses cannot answer, so keep it awake while others are testing.

One deployable folder for static hosting: `npm run build:site` → `dist/site/`
(website at `/`, member app at `/app/`). The build ends with the site check (`npm run check:site`), which fails on SEO
mistakes such as a repeated title, a wrong canonical link, a broken link or a sitemap that misses a page. Preview it with `npm run preview:site` (http://localhost:8080): it applies
`_headers` and `_redirects` the way Cloudflare Pages does, so the security headers and the app's routing can be checked
before a deploy. With `API_ORIGIN=http://127.0.0.1:8788` it also passes `/api` to a running sandbox; that sandbox must
allow the preview's origin (`SANDBOX_MEMBER_ORIGIN=http://localhost:8080`).

Checks: `npm run typecheck`, `npm test`, `npm run build`, and `npm run build:site` (with its site check).
Accessibility (see `docs/ARCHITECTURE.md`, "Accessibility"): the site check covers what the HTML shows; for the rest, open
a page in `npm run preview:site` and run `(await import('/__audit/run.js')).audit()` in the browser's console.

Text and translations (English and Sinhala; see `docs/ARCHITECTURE.md`, "Languages"): the app, emails and the website
are in both languages, the website's Sinhala pages under `/si/` (e.g. http://localhost:4321/si/pricing/). `npm run
text:export` writes the reviewer's spreadsheet (app, messages, emails and the website) to `dist/text/`; `npm run text:import -- <file.xlsx>` reads the reviewed file back (add
`--dry-run` to only check it); `npm run text:status` shows how much is translated and approved.

## Secrets

Never commit real keys; only `*.example` files are tracked. Browser-visible values start with
`VITE_` and must be public. Database, auth, Resend, SMS, R2 and Turnstile secrets live only in `apps/api/.env`
locally and in the API host's secret store (Fly.io / Railway) when deployed. The Turnstile bot check stays off while
`TURNSTILE_SECRET_KEY` is empty; production refuses to start without it. Production also needs `CLIENT_IP_HEADER`
(not a secret): the header the host sets to the visitor's address, for rate limits (`cf-connecting-ip` behind
Cloudflare, `fly-client-ip` on Fly.io).
