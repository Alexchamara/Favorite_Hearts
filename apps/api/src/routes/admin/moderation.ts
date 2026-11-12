/**
 * Moderating content from the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-4), for both staff roles.
 *
 *   GET  /api/admin/moderation/photos?show=attention|hidden   photos with open reports or hidden ones, newest first
 *   POST /api/admin/moderation/photos/:id/hide       { reason }  hide a photo yourself, whatever its reports say
 *   POST /api/admin/moderation/photos/:id/restore    { note }    dismiss its open reports and show it again
 *   POST /api/admin/moderation/profiles/:id/restore  { note }    the same for a profile hidden by reports
 *   POST /api/admin/moderation/profiles/:id/suspend   { reason }  step-up; plan time stops (decision A5)
 *   POST /api/admin/moderation/profiles/:id/unsuspend { reason }  step-up; plan time resumes
 *
 * OWNER-DECISIONS section 7: staff review every auto-hide promptly and restore wrongly hidden content. Content stays
 * hidden after a restore when a report about it was upheld. Everything runs as the staff member (row-level security
 * and the app.* functions check the role again) and is audited.
 */
import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { isoDate, parse, readJson, withActor, type AppEnv } from '../../http.ts';
import { audit } from '../../lib/audit.ts';
import { rows } from '../../lib/profile-view.ts';
import { requireStaff } from '../../middleware/session.ts';

export const moderation = new Hono<AppEnv>().use(requireStaff('owner', 'backup_reviewer'));

const reasonSchema = z.object({ reason: z.string().trim().min(3).max(300) });
const noteSchema = z.object({ note: z.string().trim().min(3).max(300) });

moderation.get('/photos', async (c) => {
  const show = parse(z.enum(['attention', 'hidden']).default('attention'), c.req.query('show'));
  const photos = await withActor(c, async (tx) => {
    const found = rows<{
      id: string;
      profile_id: string;
      display_name: string | null;
      slot: number;
      is_cover: boolean;
      moderation_status: string;
      staff_hidden_at: string | Date | null;
      open_reports: number;
      upheld_reports: number;
      categories: string[] | null;
      first_reported_at: string | Date | null;
      original_key: string | null;
      blurred_key: string;
    }>(
      await tx.execute(sql`
        select ph.id, ph.profile_id, p.display_name, ph.slot, ph.is_cover, ph.moderation_status::text as moderation_status,
               ph.staff_hidden_at,
               (select count(*)::int from report r where r.target_photo_id = ph.id and r.status = 'open') as open_reports,
               (select count(*)::int from report r where r.target_photo_id = ph.id and r.status = 'upheld') as upheld_reports,
               (select array_agg(distinct r.category::text) from report r where r.target_photo_id = ph.id and r.status = 'open') as categories,
               (select min(r.created_at) from report r where r.target_photo_id = ph.id and r.status = 'open') as first_reported_at,
               o.object_key as original_key, ph.blurred_key
        from photo ph
        join profile p on p.id = ph.profile_id and p.status <> 'deleted'
        left join photo_original o on o.photo_id = ph.id
        where ${
          show === 'hidden'
            ? sql`ph.moderation_status = 'hidden'`
            : sql`exists (select 1 from report r where r.target_photo_id = ph.id and r.status = 'open')`
        }
        order by ph.moderation_status = 'hidden' desc, first_reported_at nulls last
        limit 100`),
    );
    const { storage } = c.var.deps;
    const list = [];
    for (const row of found) {
      list.push({
        id: row.id,
        profileId: row.profile_id,
        profileName: row.display_name,
        slot: row.slot,
        isCover: row.is_cover,
        hidden: row.moderation_status === 'hidden',
        staffHidden: Boolean(row.staff_hidden_at),
        openReports: row.open_reports,
        upheldReports: row.upheld_reports,
        categories: row.categories ?? [],
        firstReportedAt: isoDate(row.first_reported_at),
        // A short-lived link to the original (staff review the real photo, as for a reported profile).
        url: row.original_key ? await storage.signedGetUrl('private', row.original_key) : await storage.signedGetUrl('derived', row.blurred_key),
      });
    }
    return list;
  });
  return c.json({ photos });
});

moderation.post('/photos/:id/hide', async (c) => {
  const id = parse(z.uuid(), c.req.param('id'));
  const { reason } = parse(reasonSchema, await readJson(c));
  const hidden = await withActor(c, async (tx) => {
    const [row] = rows<{ hidden: boolean }>(await tx.execute(sql`select app.set_photo_hidden(${id}, true) as hidden`));
    await audit(c, tx, { action: 'photo.hidden', entityType: 'photo', entityId: id, reason });
    return row!.hidden;
  });
  return c.json({ hidden });
});

moderation.post('/photos/:id/restore', async (c) => {
  const id = parse(z.uuid(), c.req.param('id'));
  const { note } = parse(noteSchema, await readJson(c));
  const result = await withActor(c, async (tx) => {
    const [target] = rows<{ profile_id: string }>(await tx.execute(sql`select profile_id from photo where id = ${id}`));
    const [row] = rows<{ r: { dismissed: number; hidden: boolean } }>(
      await tx.execute(sql`select app.restore_content(${target?.profile_id ?? null}::uuid, ${id}::uuid, ${note}) as r`),
    );
    await audit(c, tx, { action: 'photo.restored', entityType: 'photo', entityId: id, reason: note, metadata: row!.r });
    return row!.r;
  });
  return c.json(result);
});

moderation.post('/profiles/:id/restore', async (c) => {
  const id = parse(z.uuid(), c.req.param('id'));
  const { note } = parse(noteSchema, await readJson(c));
  const result = await withActor(c, async (tx) => {
    const [row] = rows<{ r: { dismissed: number; hidden: boolean } }>(await tx.execute(sql`select app.restore_content(${id}::uuid, null, ${note}) as r`));
    await audit(c, tx, { action: 'profile.restored', entityType: 'profile', entityId: id, reason: note, metadata: row!.r });
    return row!.r;
  });
  return c.json(result);
});

moderation.post('/profiles/:id/suspend', async (c) => {
  const id = parse(z.uuid(), c.req.param('id'));
  const { reason } = parse(reasonSchema, await readJson(c));
  const changed = await withActor(c, async (tx) => {
    const [row] = rows<{ changed: boolean }>(await tx.execute(sql`select app.suspend_profile(${id}, ${reason}) as changed`));
    if (row!.changed) await audit(c, tx, { action: 'profile.suspended', entityType: 'profile', entityId: id, reason });
    return row!.changed;
  });
  return c.json({ status: 'suspended', changed });
});

moderation.post('/profiles/:id/unsuspend', async (c) => {
  const id = parse(z.uuid(), c.req.param('id'));
  const { reason } = parse(reasonSchema, await readJson(c));
  const changed = await withActor(c, async (tx) => {
    const [row] = rows<{ changed: boolean }>(await tx.execute(sql`select app.unsuspend_profile(${id}) as changed`));
    if (row!.changed) await audit(c, tx, { action: 'profile.unsuspended', entityType: 'profile', entityId: id, reason });
    return row!.changed;
  });
  return c.json({ changed });
});
