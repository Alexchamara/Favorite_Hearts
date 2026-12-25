/**
 * Builds the real API (createApp + Better-Auth) on PGlite, with in-memory file storage and an
 * outbox instead of email/SMS, plus a browser-like client that keeps cookies. No network, Neon,
 * R2, Resend or SMS provider is used.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import sharp from 'sharp';
import { requiredSides, type DocumentType } from '@fh/shared';
import type { AccessVerifier } from '../src/admin/access.ts';
import { createAdminAuth } from '../src/admin/auth.ts';
import { createStaffInvite } from '../src/admin/invites.ts';
import { createApp } from '../src/app.ts';
import { createAuth } from '../src/auth.ts';
import type { Config } from '../src/config.ts';
import * as schema from '../src/db/schema/index.ts';
import type { Deps } from '../src/http.ts';
import type { EmailMessage, Messenger, SmsMessage } from '../src/messaging/messenger.ts';
import type { Turnstile } from '../src/middleware/turnstile.ts';
import type { Storage } from '../src/storage/storage.ts';

export const ORIGIN = 'http://localhost:5173';
/** The admin site (docs/ADMIN-PANEL-PLAN.md): its own origin, reaching the API under /api/admin. */
export const ADMIN_ORIGIN = 'http://localhost:5190';
export const SECURITY_MAILBOX = 'security@favoritehearts.test';
const API = 'http://localhost:8787';

/** `accounts`: addresses that signed up through Client.signIn, so the next signIn logs in with the password instead. */
export type Outbox = { emails: EmailMessage[]; sms: SmsMessage[]; accounts?: Set<string> };
/** Every member the tests sign up gets this password (member-access.test.ts tries others). */
export const TEST_PASSWORD = 'a quiet evening by the lake';
/** The API answers with JSON shaped per route; tests read it loosely. */
export type Res = { status: number; body: any };
type FetchApp = { request: (input: string, init?: RequestInit) => Response | Promise<Response> };

/**
 * `turnstile`: a fake bot check (the real one asks Cloudflare); none by default, as in development.
 * `rateLimit`: on only in the tests of the limits themselves; the client's x-forwarded-for is the trusted address.
 */
export async function createTestApp(
  options: { turnstile?: Turnstile; rateLimit?: boolean; accessVerifier?: AccessVerifier; adminCodeReplayGuard?: boolean } = {},
) {
  const db = drizzle({ client: new PGlite(), schema });
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });

  const outbox: Outbox = { emails: [], sms: [], accounts: new Set() };
  const messenger: Messenger = {
    smsEnabled: true,
    sendEmail: async (message) => void outbox.emails.push(message),
    sendSms: async (message) => void outbox.sms.push(message),
  };
  const files = new Map<string, Buffer>();
  const storage: Storage & { failDeletes: boolean } = {
    configured: true,
    failDeletes: false,
    async put(bucket, key, body) {
      files.set(`${bucket}/${key}`, body);
    },
    async get(bucket, key) {
      return files.get(`${bucket}/${key}`) ?? null;
    },
    async delete(bucket, key) {
      if (this.failDeletes) throw new Error('storage unreachable');
      files.delete(`${bucket}/${key}`);
    },
    async signedGetUrl(bucket, key) {
      return `https://storage.test/${bucket}/${key}?signature=test`;
    },
  };
  const config: Config = {
    nodeEnv: 'test',
    apiUrl: API,
    memberAppUrl: 'http://localhost:4321/app',
    allowedOrigins: [ORIGIN],
    authSecret: 'test-only-secret-0123456789abcdefghijklmnop',
    rateLimit: options.rateLimit ?? false,
    clientIpHeader: 'x-forwarded-for',
    signedUrlTtlSeconds: 120,
    adminOrigin: ADMIN_ORIGIN,
    cloudflareAccess: null,
    securityAlertEmail: SECURITY_MAILBOX,
    // Off by default here: the tests sign one account in many times within the same 30 seconds.
    adminCodeReplayGuard: options.adminCodeReplayGuard ?? false,
  };
  const auth = createAuth({ db, config, messenger });
  const adminAuth = createAdminAuth({ db, config });
  const deps: Deps = {
    config,
    db,
    auth,
    adminAuth,
    accessVerifier: options.accessVerifier ?? null,
    storage,
    messenger,
    turnstile: options.turnstile ?? null,
  };
  const app = createApp(deps);
  return { app, db, deps, outbox, files, storage, client: () => new Client(app, outbox), adminClient: () => new AdminClient(app) };
}

/** The last 6-digit code sent to `to` by email or SMS. */
export function latestCode(outbox: Outbox, to: string): string {
  const message = [...outbox.emails.map((m) => ({ to: m.to, text: m.text })), ...outbox.sms.map((m) => ({ to: m.to, text: m.body }))]
    .filter((m) => m.to === to)
    .at(-1);
  const code = message?.text.match(/\b(\d{6})\b/)?.[1];
  assert.ok(code, `no code was sent to ${to}`);
  return code;
}

/** The invitation token from the last invitation emailed to `to` (it is in the link's fragment). */
export function latestInvitationToken(outbox: Outbox, to: string): string {
  const token = outbox.emails.filter((m) => m.to === to).at(-1)?.text.match(/invite#([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(token, `no invitation link was sent to ${to}`);
  return token;
}

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits), as an authenticator app computes it. */
export function totp(otpauthUri: string, at = Date.now()): string {
  const secret = new URL(otpauthUri).searchParams.get('secret') ?? '';
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of secret.replace(/=+$/, '').toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hmac = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export class Client {
  private cookies = new Map<string, string>();
  /** Extra headers sent with every request, e.g. a Turnstile token. */
  headers: Record<string, string> = {};

  constructor(
    private app: FetchApp,
    private outbox: Outbox,
  ) {}

  /** The raw response, with cookies kept as a browser would (see `request` for parsed JSON). */
  async send(method: string, path: string, body?: unknown): Promise<Response> {
    const headers = new Headers({ origin: ORIGIN, 'x-forwarded-for': '127.0.0.1', ...this.headers });
    if (body !== undefined && !(body instanceof FormData)) headers.set('content-type', 'application/json');
    if (this.cookies.size) headers.set('cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    const res = await this.app.request(`${API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [pair = ''] = cookie.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (!value || /max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  async request(method: string, path: string, body?: unknown): Promise<Res> {
    const res = await this.send(method, path, body);
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // not JSON
    }
    return { status: res.status, body: parsed };
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body: unknown = {}) => this.request('POST', path, body);
  patch = (path: string, body: unknown) => this.request('PATCH', path, body);
  put = (path: string, body: unknown) => this.request('PUT', path, body);
  delete = (path: string) => this.request('DELETE', path);

  /**
   * Adds the photos a document needs (the front, and the back of an NIC or driving licence, or `sides`), then sends them
   * for review: what the verification page does. Returns the first refusal, or the new case.
   */
  async sendDocument(documentType: string = 'nic', sides?: string[]): Promise<Res> {
    const photo = await testDocumentPhoto();
    // Every identity check includes a selfie (owner, 2 Dec 2026).
    for (const side of sides ?? requiredSides(documentType as DocumentType, true)) {
      const added = await this.post('/api/v1/verification/drafts', photoForm(side, photo));
      if (added.status !== 201) return added;
    }
    return this.post('/api/v1/verification', { documentType });
  }

  /**
   * Signs a member in as the screens do (owner decision, 11 Nov 2026): the first time, sign up with TEST_PASSWORD and
   * confirm with the emailed code; afterwards, log in with the password. `name` is the account holder's name; without
   * one the account has none yet (as an account whose holder has not named it).
   */
  async signIn(email: string, name?: string): Promise<this> {
    const accounts = (this.outbox.accounts ??= new Set());
    if (accounts.has(email)) {
      const loggedIn = await this.post('/api/auth/sign-in/email', { email, password: TEST_PASSWORD });
      if (loggedIn.status === 200) {
        if (name) assert.equal((await this.post('/api/auth/update-user', { name })).status, 200);
        return this;
      }
      // The account was deleted since: this person signs up again.
      assert.equal(loggedIn.status, 401, JSON.stringify(loggedIn.body));
      accounts.delete(email);
    }
    const sent = await this.post('/api/auth/member/sign-up', { name: name ?? 'Unnamed', email, password: TEST_PASSWORD, residenceCountry: 'LK', consent: true });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const created = await this.post('/api/auth/member/sign-up/verify', { email, code: latestCode(this.outbox, email) });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    accounts.add(email);
    if (!name) assert.equal((await this.post('/api/auth/update-user', { name: '' })).status, 200);
    return this;
  }

  /** Adds and verifies a phone number by SMS code, as Better-Auth does for signed-in members. */
  async verifyPhone(phoneNumber: string): Promise<Res> {
    assert.equal((await this.post('/api/auth/phone-number/send-otp', { phoneNumber })).status, 200);
    return this.post('/api/auth/phone-number/verify', {
      phoneNumber,
      code: latestCode(this.outbox, phoneNumber),
      updatePhoneNumber: true,
    });
  }
}

/**
 * A browser on the admin site: its own origin and cookies, and the header every admin-site request carries.
 * Paths are under /api/admin.
 */
export class AdminClient {
  cookies = new Map<string, string>();
  headers: Record<string, string> = {};

  constructor(private app: FetchApp) {}

  async request(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Res> {
    const headers = new Headers({ origin: ADMIN_ORIGIN, 'x-fh-admin': '1', 'x-forwarded-for': '198.51.100.7', 'user-agent': 'TestBrowser/1.0', ...this.headers, ...extra });
    if (body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
    if (this.cookies.size) headers.set('cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    // Paths are under /api/admin unless given in full (as the staff tests write them: /api/admin/staff/...).
    const res = await this.app.request(`${API}${path.startsWith('/api/') ? path : `/api/admin${path}`}`, {
      method,
      headers,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [pair = ''] = cookie.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (!value || /max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // not JSON
    }
    return { status: res.status, body: parsed };
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body: unknown = {}) => this.request('POST', path, body);
  put = (path: string, body: unknown) => this.request('PUT', path, body);
  patch = (path: string, body: unknown) => this.request('PATCH', path, body);
  delete = (path: string) => this.request('DELETE', path);
}

/** Every staff member the tests make gets this password (chosen on their invitation link). */
export const STAFF_TEST_PASSWORD = 'a long staff passphrase 2026';

/**
 * A staff member as on the real admin site: invited, password chosen on the link, authenticator app set up, then signed
 * in with the password and a code. `enrol: false` stops after choosing the password (two-step login not set up).
 */
export async function staffBrowser(
  t: { deps: Deps; adminClient: () => AdminClient },
  email: string,
  role: 'owner' | 'backup_reviewer',
  options: { name?: string; enrol?: boolean } = {},
): Promise<AdminClient & { totpURI?: string }> {
  const { link } = await createStaffInvite(t.deps, { email, name: options.name ?? (role === 'owner' ? 'Owner' : 'Reviewer'), role, invitedBy: null });
  const setup = t.adminClient();
  const accepted = await setup.post('/auth/staff-invite/accept', { token: link.split('#')[1], password: STAFF_TEST_PASSWORD });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  if (options.enrol === false) return setup;
  const enabled = await setup.post('/auth/two-factor/enable', { password: STAFF_TEST_PASSWORD });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
  const totpURI = enabled.body.totpURI as string;
  assert.equal((await setup.post('/auth/two-factor/verify-totp', { code: totp(totpURI) })).status, 200);
  const browser = t.adminClient() as AdminClient & { totpURI?: string };
  const signedIn = await browser.post('/auth/sign-in/email', { email, password: STAFF_TEST_PASSWORD });
  assert.equal(signedIn.body?.twoFactorRedirect, true, JSON.stringify(signedIn.body));
  assert.equal((await browser.post('/auth/two-factor/verify-totp', { code: totp(totpURI) })).status, 200);
  browser.totpURI = totpURI;
  return browser;
}

let documentPhoto: Promise<Buffer> | null = null;
/** A plain test photo of a document, large enough to be read (MIN_DOCUMENT_PIXELS). */
export const testDocumentPhoto = () =>
  (documentPhoto ??= sharp({ create: { width: 900, height: 560, channels: 3, background: '#d8d2c4' } }).jpeg().toBuffer());

/** The form the verification page sends for one photo. */
export function photoForm(side: string, photo: Buffer | Blob) {
  const form = new FormData();
  form.set('side', side);
  form.set('file', new File([photo instanceof Blob ? photo : new Uint8Array(photo)], 'document.jpg', { type: 'image/jpeg' }));
  return form;
}
