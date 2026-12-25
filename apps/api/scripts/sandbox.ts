/**
 * Local sandbox: the real API on an in-memory Postgres (PGlite) with every migration applied.
 * Emails and SMS (codes, invitation links) are printed to this console instead of being sent,
 * and files are kept in memory. It never reads apps/api/.env and never touches Neon, Resend,
 * an SMS provider or R2; everything is gone when it stops. For trying the screens only.
 *
 *   npm run dev:sandbox      → member app at http://localhost:5174/app/ (API on :8788)
 *
 * Staff use the admin site (apps/admin, docs/ADMIN-PANEL-PLAN.md) at SANDBOX_ADMIN_ORIGIN (default
 * http://localhost:5190): `npm run dev -w @fh/admin` with API_ORIGIN pointing here. Two invitation links (owner and
 * backup reviewer) are printed at start-up; each works once. On the link the person chooses their password and sets
 * up the authenticator app, as on a real environment.
 *
 * Four synthetic test members are seeded (verified, published, "Sandbox test member" in their bio),
 * so discovery and requests can be tried at once. They log in with their email address and a random password printed
 * below (one for all four, new on every start), as members do since 11 Nov 2026. Buying a plan needs the owner to enter payment details
 * first (nothing is pre-filled), so a sandbox-only route also grants a test plan directly:
 * POST http://127.0.0.1:8788/sandbox/plans.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { Hono } from 'hono';
import sharp from 'sharp';
import { createApp } from '../src/app.ts';
import { createAdminAuth } from '../src/admin/auth.ts';
import { createStaffInvite } from '../src/admin/invites.ts';
import { createAuth } from '../src/auth.ts';
import type { Config } from '../src/config.ts';
import * as schema from '../src/db/schema/index.ts';
import type { Deps } from '../src/http.ts';
import type { Messenger } from '../src/messaging/messenger.ts';
import { createTurnstile } from '../src/middleware/turnstile.ts';
import { withLoopbackTwins } from '../src/lib/loopback.ts';
import { processPhoto } from '../src/storage/images.ts';
import { newObjectKey, type Storage } from '../src/storage/storage.ts';

// Ports can be moved (e.g. to run a second sandbox): SANDBOX_API_PORT and SANDBOX_MEMBER_ORIGIN.
const API_PORT = Number(process.env.SANDBOX_API_PORT ?? 8788);
const MEMBER_ORIGIN = process.env.SANDBOX_MEMBER_ORIGIN ?? 'http://localhost:5174';
const ADMIN_ORIGIN = process.env.SANDBOX_ADMIN_ORIGIN ?? 'http://localhost:5190';
// Optional bot check: TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA is Cloudflare's always-passing test
// secret (pair it with VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA for the member app). Off by default.
const turnstileSecret = process.env.TURNSTILE_SECRET_KEY || null;

const db = drizzle({ client: new PGlite(), schema });
await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });

const line = '─'.repeat(72);
const messenger: Messenger = {
  smsEnabled: true,
  async sendEmail({ to, subject, text }) {
    console.log(`\n${line}\n[sandbox email] to ${to}\nSubject: ${subject}\n\n${text}\n${line}`);
  },
  async sendSms({ to, body }) {
    console.log(`\n${line}\n[sandbox sms] to ${to}\n${body}\n${line}`);
  },
};

// Files stay in memory; staff get a data: URL instead of a signed storage link.
const files = new Map<string, Buffer>();
const storage: Storage = {
  configured: true,
  async put(bucket, key, body) {
    files.set(`${bucket}/${key}`, body);
  },
  async get(bucket, key) {
    return files.get(`${bucket}/${key}`) ?? null;
  },
  async delete(bucket, key) {
    files.delete(`${bucket}/${key}`);
  },
  async signedGetUrl(bucket, key) {
    const body = files.get(`${bucket}/${key}`);
    return body ? `data:image/jpeg;base64,${body.toString('base64')}` : 'data:,';
  },
};

const config: Config = {
  nodeEnv: 'development',
  apiUrl: `http://localhost:${API_PORT}`,
  memberAppUrl: `${MEMBER_ORIGIN}/app`,
  allowedOrigins: withLoopbackTwins([MEMBER_ORIGIN]),
  authSecret: randomBytes(32).toString('base64'),
  rateLimit: true,
  clientIpHeader: null,
  signedUrlTtlSeconds: 120,
  // The admin site (docs/ADMIN-PANEL-PLAN.md); no Cloudflare Access in the sandbox. Alerts are printed like any email.
  adminOrigin: ADMIN_ORIGIN,
  cloudflareAccess: null,
  securityAlertEmail: 'security@sandbox.test',
  adminCodeReplayGuard: true,
};
const auth = createAuth({ db, config, messenger });
const deps: Deps = {
  config,
  db,
  auth,
  adminAuth: createAdminAuth({ db, config }),
  accessVerifier: null,
  storage,
  messenger,
  turnstile: turnstileSecret ? createTurnstile(turnstileSecret) : null,
};

const ownerInvite = await createStaffInvite(deps, { email: 'owner@sandbox.test', name: 'Sandbox Owner', role: 'owner', invitedBy: null });
const reviewerInvite = await createStaffInvite(deps, { email: 'reviewer@sandbox.test', name: 'Sandbox Reviewer', role: 'backup_reviewer', invitedBy: null });

// --- Synthetic test members (sandbox only; never seeded anywhere else) ---------------------------------

const SEED = [
  { first: 'Amal', last: 'Perera', gender: 'man', birthDate: '1993-05-10', city: 'Colombo', region: 'Colombo', occupation: 'Software engineer', education: 'bachelors', heightCm: 175, religion: 'buddhist', plan: 'starter_1m', color: '#5b4a7a' },
  { first: 'Bina', last: 'Silva', gender: 'woman', birthDate: '1996-08-21', city: 'Kandy', region: 'Kandy', occupation: 'Teacher', education: 'bachelors', heightCm: 160, religion: 'christian', plan: 'premium_3m', color: '#9a6a4f', family: { motherName: 'Kamala', fatherName: 'Sunil', motherOccupation: 'Nurse', fatherOccupation: 'Accountant' } },
  { first: 'Chathu', last: 'Fernando', gender: 'woman', birthDate: '1990-01-15', city: 'Galle', region: 'Galle', occupation: 'Doctor', education: 'bachelors', heightCm: 165, religion: 'buddhist', caste: 'Govigama' },
  { first: 'Dinesh', last: 'Kumar', gender: 'man', birthDate: '1997-03-03', city: 'Jaffna', region: 'Jaffna', occupation: 'Accountant', education: 'bachelors', heightCm: 170, religion: 'hindu' },
] as const;

/** A generated placeholder photo (a colour and an initial), stored like an uploaded one. */
async function placeholderPhoto(profileId: string, initial: string, color: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800" fill="${color}"/><text x="300" y="470" font-size="300" font-family="sans-serif" fill="#ffffff" text-anchor="middle">${initial}</text><text x="300" y="740" font-size="34" font-family="sans-serif" fill="#ffffff" text-anchor="middle">Sandbox photo</text></svg>`;
  const processed = await processPhoto(await sharp(Buffer.from(svg)).png().toBuffer());
  const originalKey = newObjectKey('photos');
  const blurredKey = `${originalKey}-blurred`;
  await storage.put('private', originalKey, processed.original, 'image/jpeg');
  await storage.put('derived', blurredKey, processed.blurred, 'image/jpeg');
  const [created] = await db
    .insert(schema.photo)
    .values({ profileId, slot: 0, isCover: true, blurredKey, width: processed.width, height: processed.height })
    .returning({ id: schema.photo.id });
  await db.insert(schema.photoOriginal).values({ photoId: created!.id, objectKey: originalKey });
}

const days = (n: number) => new Date(Date.now() + n * 86_400_000);
const planTerms = new Map((await db.select().from(schema.plan)).map((p) => [p.id, { shortlistLimit: p.shortlistLimit, includedBoosts: p.includedBoosts }]));
/** A plan event keeps the shortlist limit (null: none) and the number of Boosts it was bought with. */
const termsOf = (planId: string) => planTerms.get(planId) ?? {};
// A random password for the test members (sandbox only), hashed by Better-Auth like any member's.
const memberPassword = `member-${randomBytes(9).toString('base64url')}`;
const authContext = await auth.$context;
const memberPasswordHash = await authContext.password.hash(memberPassword);
const seeded: { email: string; name: string; plan: string }[] = [];
for (const [index, member] of SEED.entries()) {
  const userId = randomUUID();
  const email = `${member.first.toLowerCase()}@sandbox.test`;
  const phone = `+9477000${String(index + 1).padStart(4, '0')}`;
  await db.insert(schema.user).values({ id: userId, name: `${member.first} ${member.last}`, email, emailVerified: true, phoneNumber: phone, phoneNumberVerified: true });
  await authContext.internalAdapter.linkAccount({ userId, providerId: 'credential', accountId: userId, password: memberPasswordHash });
  // The last member's account is from before the country was asked at registration: their first checkout asks for it.
  await db.insert(schema.memberAccount).values(index === SEED.length - 1 ? { userId } : { userId, residenceCountry: 'LK', residenceStatus: 'declared' });
  await db.insert(schema.verificationCase).values({ subjectUserId: userId, documentType: 'nic', status: 'approved', withSelfie: true, reviewedByUserId: null, reviewedAt: new Date() });
  const [created] = await db
    .insert(schema.profile)
    .values({
      management: 'self',
      createdByUserId: userId,
      candidateUserId: userId,
      displayName: member.first,
      gender: member.gender,
      birthDate: member.birthDate,
      countryCode: 'LK',
      region: member.region,
      city: member.city,
      occupation: member.occupation,
      education: member.education,
      heightCm: member.heightCm,
      maritalStatus: 'never_married',
      religion: member.religion,
      languages: ['Sinhala', 'English'],
      bio: `Sandbox test member. ${member.first} is calm, curious and close to family, and hopes for an honest, shared future.`,
      adultDeclaredAt: new Date(),
      ...('family' in member ? member.family : {}),
      ...('caste' in member ? { caste: member.caste, casteConsentedAt: new Date() } : {}),
    })
    .returning({ id: schema.profile.id });
  const profileId = created!.id;
  await db.update(schema.profile).set({ status: 'published' }).where(eq(schema.profile.id, profileId));
  await db.insert(schema.privateContact).values({ profileId, person: 'candidate', kind: 'phone', value: phone, verifiedAt: new Date() });
  if ('color' in member) await placeholderPhoto(profileId, member.first[0]!, member.color);
  if ('plan' in member) {
    await db.insert(schema.entitlementEvent).values({ profileId, kind: 'grant', planId: member.plan, startsAt: days(-1), endsAt: days(29), ...termsOf(member.plan) });
  }
  // Discover's tiers (owner, 2 Dec 2026): the second member is featured for 7 days and the third boosted for 7 days, with
  // the approved Boost payment a real one would have. Values give the shared values score something to count.
  await db.update(schema.profile).set({ values: (['family', 'honesty', 'kindness', 'growth'] as const).slice(index % 2, index % 2 + 2) as never }).where(eq(schema.profile.id, profileId));
  if (index === 1) {
    await db.insert(schema.profilePromotion).values({ profileId, kind: 'featured', startsAt: new Date(), endsAt: days(7) });
  }
  if (index === 2) {
    const [boost] = await db
      .insert(schema.paymentSubmission)
      .values({
        profileId, payerUserId: userId, product: 'boost', currency: 'LKR', amountMinor: 69900, reference: `SANDBOX-BOOST-${index}`,
        channel: 'lkr_bank_transfer', declaredResidenceCountry: 'LK', durationHours: 168, status: 'approved',
        proofKey: 'sandbox/none', settlementRef: `SANDBOX-${index}`, reviewedAt: new Date(),
      })
      .returning({ id: schema.paymentSubmission.id });
    await db.insert(schema.profilePromotion).values({ profileId, kind: 'boost', source: 'paid', startsAt: new Date(), endsAt: days(7), paymentSubmissionId: boost!.id });
  }
  seeded.push({ email, name: `${member.first} ${member.last}`, plan: 'plan' in member ? member.plan : 'no plan' });
}

// --- Sandbox-only routes, next to the real API ---------------------------------------------------------

const PLAN_IDS = ['starter_1m', 'premium_3m', 'premium_6m'];
const sandboxApp = new Hono();
let managedCount = 0;
/**
 * A shortcut for testing: grants a plan directly. The real path is a payment the owner approves in the owner
 * workspace (the owner first enters the payment details; none are pre-filled). Not reachable through the member app.
 */
sandboxApp.post('/sandbox/plans', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { profileId?: string; planId?: string; endsInMinutes?: number };
  const planId = body.planId ?? 'starter_1m';
  if (!body.profileId || !PLAN_IDS.includes(planId)) {
    return c.json({ message: `Send {"profileId": "...", "planId": one of ${PLAN_IDS.join(', ')}}.` }, 400);
  }
  // endsInMinutes: to see a plan run out (and the 72 hours a renewal receipt adds) without waiting for days.
  const endsAt = body.endsInMinutes ? new Date(Date.now() + body.endsInMinutes * 60_000) : days(planId === 'starter_1m' ? 30 : planId === 'premium_3m' ? 90 : 180);
  await db.insert(schema.entitlementEvent).values({ profileId: body.profileId, kind: 'grant', planId, startsAt: new Date(), endsAt, ...termsOf(planId) });
  return c.json({ granted: planId, endsAt });
});
/** One more verified, published member without a plan, who logs in with the test password; `country` decides LKR or USD. */
sandboxApp.post('/sandbox/members', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { name?: string; country?: string; gender?: 'man' | 'woman' };
  const name = body.name ?? 'Eshan';
  const country = body.country ?? 'LK';
  const id = randomUUID();
  const email = `${name.toLowerCase().replaceAll(' ', '-')}@sandbox.test`;
  const phone = `+9477040${String(managedCount++).padStart(4, '0')}`;
  await db.insert(schema.user).values({ id, name, email, emailVerified: true, phoneNumber: phone, phoneNumberVerified: true });
  await authContext.internalAdapter.linkAccount({ userId: id, providerId: 'credential', accountId: id, password: memberPasswordHash });
  await db.insert(schema.memberAccount).values({ userId: id, residenceCountry: country, residenceStatus: 'declared' });
  await db.insert(schema.verificationCase).values({ subjectUserId: id, documentType: 'passport', status: 'approved', withSelfie: true, reviewedAt: new Date() });
  const [created] = await db
    .insert(schema.profile)
    .values({
      management: 'self', createdByUserId: id, candidateUserId: id, displayName: name, gender: body.gender ?? 'man', birthDate: '1994-06-06', countryCode: country, region: country === 'LK' ? 'Matara' : null,
      city: country === 'LK' ? 'Matara' : 'London', occupation: 'Architect', education: 'bachelors', heightCm: 172, maritalStatus: 'never_married', languages: ['Sinhala', 'English'],
      bio: `Sandbox test member. ${name} is here to try the plans.`, adultDeclaredAt: new Date(),
    })
    .returning({ id: schema.profile.id });
  await db.update(schema.profile).set({ status: 'published' }).where(eq(schema.profile.id, created!.id));
  await db.insert(schema.privateContact).values({ profileId: created!.id, person: 'candidate', kind: 'phone', value: phone, verifiedAt: new Date() });
  return c.json({ profileId: created!.id, email });
});
/** A fuller Discover: adds up to 60 published profiles, the first `boosted` of them (the oldest) with a Boost that runs. */
sandboxApp.post('/sandbox/profiles', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { count?: number; boosted?: number };
  const count = Math.min(60, Math.max(1, Math.trunc(body.count ?? 20)));
  const boosted = Math.min(count, Math.max(0, Math.trunc(body.boosted ?? 0)));
  for (let i = 0; i < count; i += 1) {
    const [added] = await db
      .insert(schema.profile)
      .values({
        management: 'self', displayName: `${i < boosted ? 'Boost' : 'Member'} ${i + 1}`, gender: 'woman', birthDate: `199${i % 8}-04-04`, countryCode: 'LK', region: 'Matara', city: 'Matara',
        occupation: 'Teacher', education: 'bachelors', heightCm: 160, maritalStatus: 'never_married', bio: 'Sandbox test profile, to fill Discover.', adultDeclaredAt: new Date(),
      })
      .returning({ id: schema.profile.id });
    const profileId = added!.id;
    await db.update(schema.profile).set({ status: 'published' }).where(eq(schema.profile.id, profileId));
    if (i < boosted) {
      const [plan] = await db.insert(schema.entitlementEvent).values({ profileId, kind: 'grant', planId: 'premium_6m', startsAt: days(-1), endsAt: days(180), ...termsOf('premium_6m') }).returning({ id: schema.entitlementEvent.id });
      await db.insert(schema.profilePromotion).values({ profileId, kind: 'boost', source: 'included', entitlementEventId: plan!.id, startsAt: days(-1), endsAt: days(6) });
    }
  }
  return c.json({ added: count, boosted });
});
/**
 * A family-managed profile whose candidate has joined but has no approved checks yet, to try taking it over: both people
 * log in with the test password. `checked`: the candidate's phone, selfie and document are already approved. `oldFee`: the
 * candidate sent the ownership fee, with a receipt, before taking over became free (pricing v1.1).
 */
sandboxApp.post('/sandbox/managed', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { name?: string; checked?: boolean; oldFee?: boolean };
  const name = body.name ?? 'Nethmi';
  const seq = seeded.length + managedCount++;
  const person = async (who: string, phone: string | null, verified: boolean) => {
    const id = randomUUID();
    const email = `${who.toLowerCase().replaceAll(' ', '-')}@sandbox.test`;
    await db.insert(schema.user).values({ id, name: who, email, emailVerified: true, phoneNumber: phone, phoneNumberVerified: phone !== null });
    await authContext.internalAdapter.linkAccount({ userId: id, providerId: 'credential', accountId: id, password: memberPasswordHash });
    await db.insert(schema.memberAccount).values({ userId: id, residenceCountry: 'LK', residenceStatus: 'declared' });
    if (verified) await db.insert(schema.verificationCase).values({ subjectUserId: id, documentType: 'nic', status: 'approved', withSelfie: true, reviewedAt: new Date() });
    return { id, email };
  };
  const manager = await person(`${name} Mother`, `+9477010${String(seq).padStart(4, '0')}`, true);
  const candidate = await person(name, body.checked ? `+9477020${String(seq).padStart(4, '0')}` : null, Boolean(body.checked));
  const [created] = await db
    .insert(schema.profile)
    .values({
      management: 'manager', createdByUserId: manager.id, candidateUserId: candidate.id, candidateConfirmedAt: new Date(), displayName: name, gender: 'woman',
      birthDate: '1996-04-04', countryCode: 'LK', region: 'Galle', city: 'Galle', occupation: 'Teacher', education: 'bachelors', heightCm: 160,
      maritalStatus: 'never_married', languages: ['Sinhala', 'English'], bio: 'Sandbox test profile, managed by a parent.', adultDeclaredAt: new Date(),
    })
    .returning({ id: schema.profile.id });
  const profileId = created!.id;
  await db.insert(schema.profileManager).values({ profileId, managerUserId: manager.id, relationship: 'mother', authorityDeclaredAt: new Date() });
  await db.insert(schema.privateContact).values({ profileId, person: 'candidate', kind: 'phone', value: `+9477030${String(seq).padStart(4, '0')}` });
  await db.update(schema.profile).set({ status: 'published' }).where(eq(schema.profile.id, profileId));
  await db.insert(schema.entitlementEvent).values({ profileId, kind: 'grant', planId: 'premium_6m', startsAt: days(-10), endsAt: days(170), ...termsOf('premium_6m') });
  if (body.oldFee) {
    await db.insert(schema.paymentSubmission).values({
      profileId, payerUserId: candidate.id, product: 'ownership', currency: 'LKR', amountMinor: 150000, reference: `SANDBOX-FEE-${seq}`,
      channel: 'lkr_bank_transfer', declaredResidenceCountry: 'LK', status: 'pending_review', proofKey: 'sandbox/none', proofSubmittedAt: new Date(),
    });
  }
  return c.json({ profileId, manager: manager.email, candidate: candidate.email });
});
sandboxApp.route('/', createApp(deps));

// Loopback only: the sandbox prints codes and the staff password, so keep it off the local network.
serve({ fetch: sandboxApp.fetch, port: API_PORT, hostname: '127.0.0.1' }, () => {
  console.log(`${line}
Favorite Hearts sandbox (in-memory, nothing is sent or stored for real)
  Member app : ${MEMBER_ORIGIN}/app/
  Admin site : ${ADMIN_ORIGIN}/   (staff; npm run dev -w @fh/admin with API_ORIGIN=http://127.0.0.1:${API_PORT})
  Invitations (each works once; choose a password and set up an authenticator app there):
    owner    : ${ownerInvite.link}
    reviewer : ${reviewerInvite.link}
  Test members (verified and published; log in with the email address and this password):
  Password   : ${memberPassword}   (all four test members; new on every start)
${seeded.map((m) => `    ${m.email.padEnd(22)} ${m.name.padEnd(16)} ${m.plan}`).join('\n')}
  Payments   : sign in as the owner first and enter test payment details (nothing is pre-filled).
  Test plan  : curl -X POST http://127.0.0.1:${API_PORT}/sandbox/plans -H 'content-type: application/json' \\
                 -d '{"profileId":"<id from /app/profiles/<id>>","planId":"starter_1m"}'
  Bot check  : ${turnstileSecret ? 'on (Turnstile, checked with Cloudflare)' : 'off (set TURNSTILE_SECRET_KEY to try it)'}
Sign-up codes, reset links, phone codes and invitation links appear below.
${line}`);
});
