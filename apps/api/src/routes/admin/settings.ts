/**
 * The owner's rules on the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-6; packages/shared/src/settings.ts).
 *
 *   GET /api/admin/settings          every rule: what it does, its bounds, default and live value, and recent changes
 *   PUT /api/admin/settings/:key     { value, reason }   owner, step-up; audited with the value before and after
 *
 * The database rules read the new value at once (app.setting_int); the API and the member app within 30 seconds.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { PLATFORM_SETTINGS, SETTING_KEYS, settingProblem, type SettingKey } from '@fh/shared';
import { auditEvent, platformSetting } from '../../db/schema/operations.ts';
import { fail, parse, readJson, withActor, type AppEnv } from '../../http.ts';
import { audit } from '../../lib/audit.ts';
import { rows } from '../../lib/profile-view.ts';
import { forgetRules } from '../../lib/rules.ts';
import { requireStaff } from '../../middleware/session.ts';

export const settings = new Hono<AppEnv>().use(requireStaff('owner'));

settings.get('/', async (c) => {
  const { db } = c.var.deps;
  const stored = await db.select().from(platformSetting);
  const changes = await db
    .select({ key: auditEvent.entityId, at: auditEvent.createdAt, reason: auditEvent.reason, metadata: auditEvent.metadata, actor: auditEvent.actorUserId })
    .from(auditEvent)
    .where(and(eq(auditEvent.action, 'setting.changed'), eq(auditEvent.entityType, 'platform_setting')))
    .orderBy(desc(auditEvent.seq))
    .limit(30);
  const names = new Map(
    rows<{ id: string; name: string }>(await db.execute(sql`select u.id, u.name from staff_member s join auth_user u on u.id = s.user_id`)).map((r) => [r.id, r.name]),
  );
  return c.json({
    settings: SETTING_KEYS.map((key) => {
      const row = stored.find((s) => s.key === key);
      const meta = PLATFORM_SETTINGS[key];
      return {
        key,
        label: meta.label,
        help: meta.help,
        unit: meta.unit,
        min: meta.min,
        max: meta.max,
        default: meta.default,
        source: meta.source,
        onOff: 'onOff' in meta,
        value: row?.value ?? meta.default,
        updatedAt: row ? row.updatedAt.toISOString() : null,
        updatedBy: row?.updatedByUserId ? (names.get(row.updatedByUserId) ?? null) : null,
      };
    }),
    changes: changes.map((ch) => ({
      key: ch.key,
      at: ch.at.toISOString(),
      reason: ch.reason,
      before: (ch.metadata as { before?: number } | null)?.before ?? null,
      after: (ch.metadata as { after?: number } | null)?.after ?? null,
      by: ch.actor ? (names.get(ch.actor) ?? null) : null,
    })),
  });
});

settings.put('/:key', async (c) => {
  const key = c.req.param('key');
  if (!(SETTING_KEYS as string[]).includes(key)) fail(404, 'NOT_FOUND', 'api.staff.settingNotFound');
  const { value, reason } = parse(z.object({ value: z.number(), reason: z.string().trim().min(3).max(300) }), await readJson(c));
  const problem = settingProblem(key, value);
  if (problem) fail(400, 'VALIDATION', 'api.validation', { value: { key: 'api.staff.settingOutOfRange', vars: { min: PLATFORM_SETTINGS[key as SettingKey].min, max: PLATFORM_SETTINGS[key as SettingKey].max } } });
  const owner = c.var.user!.id;
  const before = await withActor(c, async (tx) => {
    const [old] = await tx.select({ value: platformSetting.value }).from(platformSetting).where(eq(platformSetting.key, key));
    if (!old) fail(404, 'NOT_FOUND', 'api.staff.settingNotFound');
    await tx.update(platformSetting).set({ value, updatedByUserId: owner }).where(eq(platformSetting.key, key));
    await audit(c, tx, { action: 'setting.changed', entityType: 'platform_setting', entityId: key, reason, metadata: { before: old.value, after: value } });
    return old.value;
  });
  forgetRules(c.var.deps.db);
  return c.json({ key, before, value });
});
