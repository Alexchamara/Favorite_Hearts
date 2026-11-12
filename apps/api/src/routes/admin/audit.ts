/**
 * The audit trail on the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-3).
 *
 *   GET  /api/admin/audit               newest first, 50 at a time (`before` = the last seq seen), with filters
 *   GET  /api/admin/audit/export        the same filters as a CSV file (owner, step-up, audited; at most 10 000 rows)
 *   GET  /api/admin/audit/chain         the last chain check (owner)
 *   POST /api/admin/audit/chain/check   check the chain now (owner)
 *
 * Reading goes through row-level security: the backup reviewer never sees payment rows, and here only their own
 * actions. Rows say who acted by name for staff; members are shown as "member" with a short id, never by name.
 */
import { and, desc, eq, gte, like, lt, lte, sql, type SQL } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { AUDIT_EXPORT_LIMIT } from '@fh/shared';
import { auditEvent } from '../../db/schema/operations.ts';
import { parse, withActor, type AppEnv } from '../../http.ts';
import { audit } from '../../lib/audit.ts';
import { checkAuditChain, latestChainCheck } from '../../lib/audit-chain.ts';
import { rows } from '../../lib/profile-view.ts';
import { requireStaff } from '../../middleware/session.ts';

export const auditTrail = new Hono<AppEnv>().use(requireStaff('owner', 'backup_reviewer'));

const filtersSchema = z.object({
  actor: z.string().trim().max(64).optional(),
  action: z.string().trim().max(80).regex(/^[a-z_.]*$/).optional(),
  entity: z.string().trim().max(40).regex(/^[a-z_]*$/).optional(),
  entityId: z.string().trim().max(64).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
type Filters = z.infer<typeof filtersSchema>;

function conditions(c: Context<AppEnv>, filters: Filters): SQL[] {
  const where: SQL[] = [];
  // The backup reviewer reads their own actions only; the owner can filter by anyone.
  const actor = c.var.staffRole === 'owner' ? (filters.actor === 'me' ? c.var.user!.id : filters.actor) : c.var.user!.id;
  if (actor) where.push(eq(auditEvent.actorUserId, actor));
  if (filters.action) where.push(like(auditEvent.action, `${filters.action}%`));
  if (filters.entity) where.push(eq(auditEvent.entityType, filters.entity));
  if (filters.entityId) where.push(eq(auditEvent.entityId, filters.entityId));
  // Days are Sri Lanka days (UTC+5:30), as everywhere on screen.
  if (filters.from) where.push(gte(auditEvent.createdAt, new Date(`${filters.from}T00:00:00+05:30`)));
  if (filters.to) where.push(lte(auditEvent.createdAt, new Date(`${filters.to}T23:59:59.999+05:30`)));
  if (filters.before) where.push(lt(auditEvent.seq, filters.before));
  return where;
}

/** Staff names for the actors in a page (members stay anonymous). */
async function staffNames(c: Context<AppEnv>, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const found = rows<{ id: string; name: string }>(
    await c.var.deps.db.execute(sql`
      select u.id, u.name from staff_member s join auth_user u on u.id = s.user_id
      where u.id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`),
  );
  return new Map(found.map((row) => [row.id, row.name]));
}

type Row = typeof auditEvent.$inferSelect;

async function view(c: Context<AppEnv>, events: Row[]) {
  const names = await staffNames(c, [...new Set(events.map((e) => e.actorUserId).filter((id): id is string => Boolean(id)))]);
  return events.map((e) => ({
    seq: e.seq,
    at: e.createdAt.toISOString(),
    actor: e.actorUserId
      ? names.has(e.actorUserId)
        ? { kind: 'staff', id: e.actorUserId, name: names.get(e.actorUserId)!, role: e.actorRole }
        : { kind: e.actorRole === 'member' ? 'member' : 'account', id: e.actorUserId.slice(0, 8) }
      : { kind: 'system' },
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId,
    reason: e.reason,
    metadata: e.metadata,
    network: e.ip,
    browser: e.userAgent,
    requestId: e.correlationId,
  }));
}

auditTrail.get('/', async (c) => {
  const filters = parse(filtersSchema, c.req.query());
  const events = await withActor(c, (tx) =>
    tx
      .select()
      .from(auditEvent)
      .where(and(...conditions(c, filters)))
      .orderBy(desc(auditEvent.seq))
      .limit(filters.limit + 1),
  );
  const page = events.slice(0, filters.limit);
  return c.json({ events: await view(c, page), next: events.length > filters.limit ? page.at(-1)!.seq : null });
});

/** A CSV cell: quoted, and a leading = + - @ made inert so a spreadsheet never runs it as a formula. */
const cell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
};

auditTrail.get('/export', requireStaff('owner'), async (c) => {
  const filters = parse(filtersSchema, c.req.query());
  const events = await withActor(c, (tx) =>
    tx
      .select()
      .from(auditEvent)
      .where(and(...conditions(c, filters)))
      .orderBy(desc(auditEvent.seq))
      .limit(AUDIT_EXPORT_LIMIT),
  );
  const viewed = await view(c, events);
  const header = ['seq', 'time_utc', 'actor', 'actor_role', 'action', 'entity_type', 'entity_id', 'reason', 'metadata', 'network', 'browser', 'request_id'];
  const lines = viewed.map((e) =>
    [
      e.seq,
      e.at,
      e.actor.kind === 'staff' ? e.actor.name : e.actor.kind === 'system' ? 'system' : `${e.actor.kind} ${e.actor.id}`,
      'role' in e.actor ? e.actor.role : '',
      e.action,
      e.entityType,
      e.entityId,
      e.reason,
      e.metadata,
      e.network,
      e.browser,
      e.requestId,
    ]
      .map(cell)
      .join(','),
  );
  const { before: _before, limit: _limit, ...used } = filters;
  await withActor(c, (tx) => audit(c, tx, { action: 'audit.exported', entityType: 'audit_event', metadata: { filters: used, rows: viewed.length } }));
  const day = new Date().toISOString().slice(0, 10);
  return c.body(`﻿${header.join(',')}\r\n${lines.join('\r\n')}\r\n`, 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="favorite-hearts-audit-${day}.csv"`,
  });
});

auditTrail.get('/chain', requireStaff('owner'), async (c) => c.json({ latest: await latestChainCheck(c.var.deps.db) }));

auditTrail.post('/chain/check', requireStaff('owner'), async (c) =>
  c.json({ latest: await checkAuditChain(c.var.deps, { userId: c.var.user!.id, role: 'owner' }) }),
);
