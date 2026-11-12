/**
 * Staff accounts, from the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-3): the owner's alone.
 *
 *   GET    /api/admin/team                       staff (active and past) and open invitations
 *   POST   /api/admin/team/invites               invite the backup reviewer → a link that works once, for 24 hours
 *   DELETE /api/admin/team/invites/:id           withdraw an open invitation
 *   POST   /api/admin/team/:userId/revoke        remove a staff member's access at once (reason)
 *   POST   /api/admin/team/:userId/reset         lost devices: two-step login and passkeys removed, a new link (reason)
 *   GET    /api/admin/team/:userId/sessions      their admin sessions
 *   POST   /api/admin/team/:userId/sessions/end  sign them out everywhere (reason)
 *
 * OWNER-DECISIONS section 10: the owner plus one trusted backup. So the panel invites backup reviewers only, one at a
 * time, and never changes an owner account (that stays with the developer, docs/ADMIN-RUNBOOK.md). Every change needs a
 * fresh passkey or code (admin/policy.ts), is audited with its reason and emails the security mailbox. Staff and
 * sign-in tables are not reachable through the API's database role, so these run as the server after the checks.
 */
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { MAX_BACKUP_REVIEWERS, normalizeEmail } from '@fh/shared';
import { createStaffInvite } from '../../admin/invites.ts';
import { session } from '../../db/schema/auth.ts';
import { staffInvite } from '../../db/schema/staff.ts';
import { fail, isoDate, parse, readJson, type AppEnv } from '../../http.ts';
import { auditSystem, requestOrigin, shortIp, shortUserAgent } from '../../lib/audit.ts';
import { rows } from '../../lib/profile-view.ts';
import { securityAlert } from '../../lib/security-alerts.ts';
import { resetTwoFactor, revokeStaff } from '../../lib/staff-accounts.ts';
import { requireStaff } from '../../middleware/session.ts';

export const team = new Hono<AppEnv>().use(requireStaff('owner'));

const inviteSchema = z.object({ email: z.string().trim().min(3).max(254), name: z.string().trim().min(1).max(80) });
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(300) });

type StaffRow = {
  id: string;
  name: string;
  email: string;
  role: 'owner' | 'backup_reviewer';
  granted_at: string | Date;
  revoked_at: string | Date | null;
  two_factor_enabled: boolean | null;
  passkeys: number | string;
  active_sessions: number | string;
  last_sign_in: string | Date | null;
};

const owner = (c: Context<AppEnv>) => ({ userId: c.var.user!.id, role: 'owner' });

/** The staff member at `userId`, refusing the owner's own account and owner accounts in general. */
async function target(c: Context<AppEnv>, userId: string) {
  if (userId === c.var.user!.id) fail(403, 'NOT_YOURSELF', 'api.staff.notYourself');
  const [found] = rows<{ id: string; name: string; email: string; role: string; revoked_at: string | Date | null }>(
    await c.var.deps.db.execute(sql`
      select u.id, u.name, u.email, s.role::text as role, s.revoked_at
      from staff_member s join auth_user u on u.id = s.user_id where s.user_id = ${userId}`),
  );
  if (!found) fail(404, 'NOT_FOUND', 'api.staff.memberNotFound');
  if (found.role === 'owner') fail(403, 'OWNER_BY_DEVELOPER', 'api.staff.ownerByDeveloper');
  return found;
}

team.get('/', async (c) => {
  const { db } = c.var.deps;
  const staff = rows<StaffRow>(
    await db.execute(sql`
      select u.id, u.name, u.email, s.role::text as role, s.granted_at, s.revoked_at, u.two_factor_enabled,
        (select count(*)::int from auth_passkey p where p.user_id = u.id) as passkeys,
        (select count(*)::int from auth_session x where x.user_id = u.id and x.realm = 'admin' and x.expires_at > now()) as active_sessions,
        (select max(e.created_at) from audit_event e where e.action = 'staff.signed_in' and e.entity_id = u.id) as last_sign_in
      from staff_member s join auth_user u on u.id = s.user_id
      order by s.revoked_at is not null, s.role, u.name`),
  );
  const invites = await db
    .select()
    .from(staffInvite)
    .where(and(isNull(staffInvite.consumedAt), isNull(staffInvite.revokedAt), gt(staffInvite.expiresAt, new Date())));
  return c.json({
    staff: staff.map((row) => ({
      userId: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      grantedAt: isoDate(row.granted_at),
      revokedAt: isoDate(row.revoked_at),
      twoFactorEnabled: Boolean(row.two_factor_enabled),
      passkeys: Number(row.passkeys),
      activeSessions: Number(row.active_sessions),
      lastSignInAt: isoDate(row.last_sign_in),
      you: row.id === c.var.user!.id,
    })),
    invites: invites.map((invite) => ({
      id: invite.id,
      email: invite.email,
      name: invite.name,
      role: invite.role,
      createdAt: invite.createdAt.toISOString(),
      expiresAt: invite.expiresAt.toISOString(),
    })),
  });
});

team.post('/invites', async (c) => {
  const { db } = c.var.deps;
  const input = parse(inviteSchema, await readJson(c));
  const email = normalizeEmail(input.email);
  if (!email) fail(400, 'VALIDATION', 'api.validation', { email: 'validation.email' });
  // One trusted backup (section 10): a second needs the first revoked, or their open invitation withdrawn.
  const [counted] = rows<{ active: number; invited: number }>(
    await db.execute(sql`
      select (select count(*)::int from staff_member where role = 'backup_reviewer' and revoked_at is null) as active,
             (select count(*)::int from staff_invite where role = 'backup_reviewer' and consumed_at is null and revoked_at is null
                and expires_at > now() and email <> ${email}) as invited`),
  );
  if (Number(counted!.active) + Number(counted!.invited) >= MAX_BACKUP_REVIEWERS) fail(409, 'BACKUP_EXISTS', 'api.staff.backupExists');
  try {
    const { link, expiresAt } = await createStaffInvite(c.var.deps, {
      email,
      name: input.name,
      role: 'backup_reviewer',
      invitedBy: owner(c),
      origin: requestOrigin(c),
    });
    return c.json({ link, expiresAt: expiresAt.toISOString() }, 201);
  } catch (err) {
    if (/member account already uses this email/.test((err as Error).message)) fail(409, 'STAFF_EMAIL_IN_USE', 'api.staff.emailIsMember');
    throw err;
  }
});

team.delete('/invites/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^[0-9a-f-]{36}$/i.test(id)) fail(404, 'NOT_FOUND', 'api.staff.inviteNotFound');
  const [withdrawn] = await c.var.deps.db
    .update(staffInvite)
    .set({ revokedAt: new Date() })
    .where(and(eq(staffInvite.id, id), isNull(staffInvite.consumedAt), isNull(staffInvite.revokedAt)))
    .returning({ id: staffInvite.id });
  if (!withdrawn) fail(404, 'NOT_FOUND', 'api.staff.inviteNotFound');
  await auditSystem(c.var.deps.db, { action: 'staff.invite_withdrawn', entityType: 'staff_invite', entityId: id, actor: owner(c), origin: requestOrigin(c) });
  return c.body(null, 204);
});

team.post('/:userId/revoke', async (c) => {
  const { reason } = parse(reasonSchema, await readJson(c));
  const person = await target(c, c.req.param('userId'));
  if (person.revoked_at) fail(409, 'ALREADY_REVOKED', 'api.staff.alreadyRevoked');
  await revokeStaff(c.var.deps, person.email, { by: owner(c), reason, origin: requestOrigin(c) });
  return c.json({ revoked: true });
});

team.post('/:userId/reset', async (c) => {
  const { reason } = parse(reasonSchema, await readJson(c));
  const person = await target(c, c.req.param('userId'));
  if (person.revoked_at) fail(409, 'ALREADY_REVOKED', 'api.staff.alreadyRevoked');
  await resetTwoFactor(c.var.deps, person.email, { by: owner(c), reason, origin: requestOrigin(c) });
  // They cannot sign in without two-step login, so they set it up again from a new link (and choose a new password).
  const { link, expiresAt } = await createStaffInvite(c.var.deps, {
    email: person.email,
    name: person.name,
    role: 'backup_reviewer',
    invitedBy: owner(c),
    origin: requestOrigin(c),
  });
  return c.json({ link, expiresAt: expiresAt.toISOString() });
});

team.get('/:userId/sessions', async (c) => {
  const person = await target(c, c.req.param('userId'));
  const sessions = await c.var.deps.db
    .select()
    .from(session)
    .where(and(eq(session.userId, person.id), eq(session.realm, 'admin'), gt(session.expiresAt, new Date())));
  return c.json({
    sessions: sessions.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      lastActiveAt: (row.lastActiveAt ?? row.createdAt).toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      factor: row.amr,
      network: shortIp(row.ipAddress),
      browser: shortUserAgent(row.userAgent),
    })),
  });
});

team.post('/:userId/sessions/end', async (c) => {
  const { reason } = parse(reasonSchema, await readJson(c));
  const person = await target(c, c.req.param('userId'));
  const { db, config } = c.var.deps;
  const ended = await db.delete(session).where(and(eq(session.userId, person.id), eq(session.realm, 'admin'))).returning({ id: session.id });
  await auditSystem(db, {
    action: 'staff.sessions_ended',
    entityType: 'staff_member',
    entityId: person.id,
    actor: owner(c),
    reason,
    origin: requestOrigin(c),
    metadata: { sessions: ended.length },
  });
  await securityAlert(db, config, {
    key: `sessions:${person.id}:${c.var.requestId}`,
    kind: 'staff_sessions_ended',
    staff: { name: person.name, email: person.email },
    details: { sessions: String(ended.length), reason },
  });
  return c.json({ ended: ended.length });
});

