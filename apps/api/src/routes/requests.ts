/**
 * Requests and connections (OWNER-DECISIONS sections 1–4, 7). Every action that changes more than one row
 * is one database function with its own checks and locks (drizzle/0007_requests_and_privacy.sql); these
 * routes check the member is allowed, call it, and answer with what the member may see.
 */
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  blockSchema,
  engagedSchema,
  sendInterestSchema,
  SHARING_POLICY_VERSION,
  shareActionSchema,
  shortlistSchema,
  type BlockView,
  type MyReportView,
  type ConnectionView,
  type HistoryItem,
  type PlanUsage,
  type ReceivedInterests,
  type SentInterestView,
  type ShortlistView,
} from '@fh/shared';
import { block, connection, interest, shortlist } from '../db/schema/connections.ts';
import { profile } from '../db/schema/members.ts';
import { fail, isoDate, parse, readJson, withActor, type AppEnv, type Tx } from '../http.ts';
import { ageFrom, cardsById, connectionShares, scalar, sharedContacts } from '../lib/member-view.ts';
import { operatedProfile, ownProfileView, rows } from '../lib/profile-view.ts';
import { requireMember } from '../middleware/session.ts';

const idParam = (value: string | undefined) => parse(z.uuid({ error: 'api.notFound' }), value);

/** The other profile of a pair. */
const other = (pair: { profileLow: string; profileHigh: string }, mine: string) => (pair.profileLow === mine ? pair.profileHigh : pair.profileLow);

// --- Under /profiles/:id (mounted after the profiles router, whose requireMember also covers these) ---------

export const profileRequests = new Hono<AppEnv>();

profileRequests.post('/:id/interests', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(sendInterestSchema, await readJson(c));
  const key = input.idempotencyKey ?? c.req.header('Idempotency-Key') ?? null;
  const interestId = await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    const [row] = rows<{ id: string }>(
      await tx.execute(sql`select app.send_interest(${id}, ${input.receiverProfileId}, ${SHARING_POLICY_VERSION}, ${key}::text) as id`),
    );
    return row!.id;
  });
  return c.json({ id: interestId }, 201);
});

profileRequests.get('/:id/interests', async (c) => {
  const id = idParam(c.req.param('id'));
  const box = parse(z.enum(['received', 'sent'], { error: 'validation.chooseOption' }).default('received'), c.req.query('box'));
  const result = await withActor(c, async (tx): Promise<ReceivedInterests | { interests: SentInterestView[] }> => {
    await operatedProfile(tx, id);
    if (box === 'sent') return { interests: await sentInterests(c, tx, id) };
    // Sections 1 and 4: without an active plan, previews only; the sender's identity stays on the server.
    if (!(await scalar<boolean>(tx, sql`app.has_active_entitlement(${id})`))) {
      const previews = rows<{ interest_id: string; received_at: string; sender_age: number | null; sender_occupation: string | null }>(
        await tx.execute(sql`select * from app.received_interest_previews(${id})`),
      );
      return {
        identified: false,
        previews: previews.map((p) => ({ id: p.interest_id, receivedAt: isoDate(p.received_at), senderAge: p.sender_age, senderOccupation: p.sender_occupation })),
      };
    }
    const pending = await tx
      .select()
      .from(interest)
      .where(and(eq(interest.receiverProfileId, id), eq(interest.status, 'pending'), sql`not app.is_blocked(${interest.senderProfileId}, ${id})`))
      .orderBy(desc(interest.createdAt));
    const cards = await cardsById(c, tx, pending.map((i) => i.senderProfileId));
    return {
      identified: true,
      interests: pending.map((i) => ({ id: i.id, receivedAt: i.createdAt, sender: cards.get(i.senderProfileId) ?? null })),
    };
  });
  return c.json(result);
});

async function sentInterests(c: Parameters<typeof cardsById>[0], tx: Tx, id: string): Promise<SentInterestView[]> {
  const sent = await tx.select().from(interest).where(eq(interest.senderProfileId, id)).orderBy(desc(interest.createdAt)).limit(100);
  if (!sent.length) return [];
  const cards = await cardsById(c, tx, sent.map((i) => i.receiverProfileId));
  const opened = await tx.select({ id: connection.id, interestId: connection.interestId }).from(connection).where(
    inArray(
      connection.interestId,
      sent.map((i) => i.id),
    ),
  );
  const connectionOf = new Map(opened.map((o) => [o.interestId, o.id]));
  return Promise.all(
    sent.map(async (i) => ({
      id: i.id,
      status: i.status,
      createdAt: i.createdAt,
      respondedAt: i.respondedAt,
      receiver: cards.get(i.receiverProfileId) ?? null,
      connectionId: connectionOf.get(i.id) ?? null,
      cooldownUntil:
        i.status === 'declined' || i.status === 'withdrawn'
          ? isoDate(await scalar<string | null>(tx, sql`app.pair_cooldown_until(${id}, ${i.receiverProfileId})`))
          : null,
    })),
  );
}

profileRequests.get('/:id/connections', async (c) => {
  const id = idParam(c.req.param('id'));
  const list = await withActor(c, async (tx): Promise<ConnectionView[]> => {
    await operatedProfile(tx, id);
    const active = await tx
      .select()
      .from(connection)
      .where(and(isNull(connection.endedAt), sql`(${connection.profileLow} = ${id} or ${connection.profileHigh} = ${id})`))
      .orderBy(desc(connection.acceptedAt));
    const others = active.map((conn) => other(conn, id));
    const cards = await cardsById(c, tx, others);
    const hasPlan = await scalar<boolean>(tx, sql`app.has_active_entitlement(${id})`);
    const managementOf = new Map(
      (others.length ? await tx.select({ id: profile.id, management: profile.management }).from(profile).where(inArray(profile.id, others)) : []).map(
        (p) => [p.id, p.management],
      ),
    );
    return Promise.all(
      active.map(async (conn) => {
        const otherId = other(conn, id);
        const management = managementOf.get(otherId);
        const contacts = management ? await sharedContacts(tx, { id: otherId, management }) : null;
        return {
          id: conn.id,
          acceptedAt: conn.acceptedAt,
          profileId: otherId,
          profile: cards.get(otherId) ?? null,
          contacts,
          contactsHidden: contacts ? null : hasPlan ? 'not_allowed' : 'plan_needed',
          shares: await connectionShares(tx, conn.id, id, otherId),
        };
      }),
    );
  });
  return c.json({ connections: list });
});

/**
 * The History tab (decision B5, 9 Nov 2026; read-only, no schema change): requests declined or withdrawn, either
 * way, and connections that ended, newest first. Blocked members are left out. A received request's sender is shown
 * only while the acting profile has an active plan, as in the Received tab (sections 1, 4).
 */
profileRequests.get('/:id/history', async (c) => {
  const id = idParam(c.req.param('id'));
  const items = await withActor(c, async (tx): Promise<HistoryItem[]> => {
    await operatedProfile(tx, id);
    const hasPlan = await scalar<boolean>(tx, sql`app.has_active_entitlement(${id})`);
    const closed = await tx
      .select()
      .from(interest)
      .where(
        and(
          inArray(interest.status, ['declined', 'withdrawn']),
          sql`(${interest.senderProfileId} = ${id} or ${interest.receiverProfileId} = ${id})`,
          sql`not app.is_blocked(${interest.senderProfileId}, ${interest.receiverProfileId})`,
        ),
      )
      .orderBy(desc(sql`coalesce(${interest.respondedAt}, ${interest.createdAt})`))
      .limit(100);
    const ended = await tx
      .select()
      .from(connection)
      .where(
        and(
          sql`${connection.endedAt} is not null`,
          sql`(${connection.profileLow} = ${id} or ${connection.profileHigh} = ${id})`,
          sql`not app.is_blocked(${connection.profileLow}, ${connection.profileHigh})`,
        ),
      )
      .orderBy(desc(connection.endedAt))
      .limit(100);
    const otherOf = (i: { senderProfileId: string; receiverProfileId: string }) => (i.senderProfileId === id ? i.receiverProfileId : i.senderProfileId);
    const cards = await cardsById(c, tx, [...closed.map(otherOf), ...ended.map((conn) => other(conn, id))]);
    const fromInterests: HistoryItem[] = closed.map((i) => {
      const direction = i.senderProfileId === id ? 'sent' : 'received';
      return {
        kind: 'interest',
        id: i.id,
        direction,
        status: i.status,
        endReason: null,
        at: i.respondedAt ?? i.createdAt,
        profile: direction === 'received' && !hasPlan ? null : (cards.get(otherOf(i)) ?? null),
      };
    });
    const fromConnections: HistoryItem[] = ended.map((conn) => ({
      kind: 'connection',
      id: conn.id,
      direction: null,
      status: 'ended',
      endReason: conn.endReason,
      at: conn.endedAt!,
      profile: cards.get(other(conn, id)) ?? null,
    }));
    return [...fromInterests, ...fromConnections].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, 100);
  });
  return c.json({ items });
});

profileRequests.get('/:id/blocks', async (c) => {
  const id = idParam(c.req.param('id'));
  const list = await withActor(c, async (tx): Promise<BlockView[]> => {
    await operatedProfile(tx, id);
    const found = rows<{
      block_id: string;
      profile_id: string | null;
      display_name: string | null;
      blocked_at: string;
      birth_date: string | null;
      city: string | null;
      region: string | null;
      country_code: string | null;
    }>(await tx.execute(sql`select * from app.blocked_profiles(${id})`));
    // Age and place in small text on the card (owner's review notes, 7 Dec 2026); the birth date itself is not sent.
    return found.map((b) => ({
      id: b.block_id,
      profileId: b.profile_id,
      displayName: b.display_name,
      blockedAt: isoDate(b.blocked_at),
      age: b.birth_date ? ageFrom(b.birth_date) : null,
      city: b.city,
      region: b.region,
      countryCode: b.country_code,
    }));
  });
  return c.json({ blocks: list });
});

/** "Your reports" (owner, 2 Dec 2026): what this profile reported, and whether staff have looked, never the outcome. */
profileRequests.get('/:id/reports', async (c) => {
  const id = idParam(c.req.param('id'));
  const list = await withActor(c, async (tx): Promise<MyReportView[]> => {
    await operatedProfile(tx, id);
    const found = rows<{
      report_id: string;
      profile_id: string | null;
      display_name: string | null;
      category: MyReportView['category'];
      photo: boolean;
      reviewed: boolean;
      reported_at: string;
    }>(await tx.execute(sql`select * from app.my_reports(${id})`));
    return found.map((r) => ({
      id: r.report_id,
      profileId: r.profile_id,
      displayName: r.display_name,
      category: r.category,
      photo: r.photo,
      reviewed: r.reviewed,
      reportedAt: isoDate(r.reported_at),
    }));
  });
  return c.json({ reports: list });
});

profileRequests.post('/:id/blocks', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(blockSchema, await readJson(c));
  const blockId = await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    const [row] = rows<{ id: string }>(await tx.execute(sql`select app.block_profile(${id}, ${input.profileId}) as id`));
    return row!.id;
  });
  return c.json({ id: blockId }, 201);
});

/** Unblocking does not bring back an ended connection; the 7-day wait still applies to new requests. */
profileRequests.delete('/:id/blocks/:blockId', async (c) => {
  const id = idParam(c.req.param('id'));
  const blockId = idParam(c.req.param('blockId'));
  await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    const lifted = await tx
      .update(block)
      .set({ revokedAt: new Date() })
      .where(and(eq(block.id, blockId), eq(block.blockerProfileId, id), isNull(block.revokedAt)))
      .returning({ id: block.id });
    if (!lifted.length) fail(404, 'NOT_FOUND', 'api.blocks.notFound');
  });
  return c.body(null, 204);
});

// --- The shortlist (N03, owner 6 Nov 2026): saved profiles, private to the people who operate the profile ---------

profileRequests.get('/:id/shortlist', async (c) => {
  const id = idParam(c.req.param('id'));
  const view = await withActor(c, async (tx): Promise<ShortlistView> => {
    await operatedProfile(tx, id);
    const saved = await tx.select().from(shortlist).where(eq(shortlist.ownerProfileId, id)).orderBy(desc(shortlist.createdAt));
    // Cards only for profiles this member may still see; the rest stay listed so they can be removed.
    const cards = await cardsById(c, tx, saved.map((s) => s.targetProfileId));
    return {
      items: saved.map((s) => ({ profileId: s.targetProfileId, savedAt: s.createdAt, profile: cards.get(s.targetProfileId) ?? null })),
      // The plan's own limit as bought (null: none), or the rule without a plan.
      limit: await scalar<number | null>(tx, sql`app.shortlist_limit(${id})`),
    };
  });
  return c.json(view);
});

/** Saving twice is fine: the profile is already there. */
profileRequests.post('/:id/shortlist', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(shortlistSchema, await readJson(c));
  await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    await tx.execute(sql`select app.shortlist_add(${id}, ${input.profileId})`);
  });
  return c.body(null, 204);
});

profileRequests.delete('/:id/shortlist/:profileId', async (c) => {
  const id = idParam(c.req.param('id'));
  const target = idParam(c.req.param('profileId'));
  await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    await tx.delete(shortlist).where(and(eq(shortlist.ownerProfileId, id), eq(shortlist.targetProfileId, target)));
  });
  return c.body(null, 204);
});

/** Section 2: the active plan and what is left of today's and this month's requests. */
profileRequests.get('/:id/plan', async (c) => {
  const id = idParam(c.req.param('id'));
  const usage = await withActor(c, async (tx): Promise<PlanUsage> => {
    await operatedProfile(tx, id);
    const [row] = rows<{
      active: boolean;
      plan_id: string | null;
      plan_name: string | null;
      ends_at: string | null;
      ended: boolean;
      daily_cap: number | null;
      monthly_cap: number | null;
      daily_used: number;
      grace_ends_at: string | Date | null;
      monthly_used: number;
    }>(
      await tx.execute(sql`
        select app.has_active_entitlement(${id}) as active, e.plan_id, p.name as plan_name, e.ends_at, e.ends_at <= now() as ended,
               e.ends_at + make_interval(days => app.setting_int('renewal_grace_days', 3)) as grace_ends_at,
          coalesce(e.daily_request_cap, p.daily_request_cap) as daily_cap,
          coalesce(e.monthly_request_cap, p.monthly_request_cap) as monthly_cap,
          (select count(*)::int from quota_ledger q where q.profile_id = ${id}
             and q.charged_at >= date_trunc('day', now() at time zone 'Asia/Colombo') at time zone 'Asia/Colombo') as daily_used,
          (select count(*)::int from quota_ledger q where q.profile_id = ${id}
             and q.charged_at >= e.starts_at + floor(extract(epoch from now() - e.starts_at) / 2592000) * interval '30 days') as monthly_used
        from entitlement_event e left join plan p on p.id = e.plan_id
        where e.profile_id = ${id} order by e.seq desc limit 1`),
    );
    if (!row?.active) {
      return { active: false, planId: null, planName: null, endsAt: null, inGrace: false, graceEndsAt: null, daily: null, monthly: null };
    }
    const endsAt = new Date(row.ends_at!);
    return {
      active: true,
      planId: row.plan_id,
      planName: row.plan_name,
      endsAt: endsAt.toISOString(),
      // Section 3 (owner decision, 29 Oct 2026): ended, but a renewal receipt sent in time is waiting for review.
      inGrace: row.ended,
      graceEndsAt: row.ended ? isoDate(row.grace_ends_at) : null,
      daily: row.daily_cap === null ? null : { used: row.daily_used, cap: row.daily_cap },
      monthly: row.monthly_cap === null ? null : { used: row.monthly_used, cap: row.monthly_cap },
    };
  });
  return c.json(usage);
});

/** Section 7: hides the profile and ends its plan, after the member confirmed the forfeit warning. */
profileRequests.post('/:id/engaged', async (c) => {
  const id = idParam(c.req.param('id'));
  parse(engagedSchema, await readJson(c));
  const userId = c.var.user!.id;
  const view = await withActor(c, async (tx) => {
    await operatedProfile(tx, id);
    await tx.execute(sql`select app.mark_engaged(${id})`);
    return ownProfileView(tx, id, userId);
  });
  return c.json(view);
});

// --- /interests/:id and /connections/:id ----------------------------------------------------------------

export const interests = new Hono<AppEnv>().use(requireMember);

interests.post('/:id/accept', async (c) => {
  const id = idParam(c.req.param('id'));
  const connectionId = await withActor(c, async (tx) => {
    const [row] = rows<{ id: string }>(await tx.execute(sql`select app.accept_interest(${id}) as id`));
    return row!.id;
  });
  return c.json({ connectionId });
});

/** Declining needs the receiver's plan, like accepting (section 1); withdrawing is for the sender. */
async function closeInterest(tx: Tx, id: string, status: 'declined' | 'withdrawn') {
  const [found] = await tx.select().from(interest).where(eq(interest.id, id));
  if (!found) fail(404, 'NOT_FOUND', 'api.requests.notFound');
  const side = status === 'declined' ? found.receiverProfileId : found.senderProfileId;
  if (!(await scalar<boolean>(tx, sql`app.can_manage_interests(${side})`))) fail(404, 'NOT_FOUND', 'api.requests.notFound');
  if (found.status !== 'pending') fail(409, 'REQUEST_CLOSED', 'api.requests.closed');
  if (status === 'declined' && !(await scalar<boolean>(tx, sql`app.has_active_entitlement(${side})`))) {
    fail(403, 'PLAN_REQUIRED', 'api.requests.planRequired');
  }
  const changed = await tx
    .update(interest)
    .set({ status })
    .where(and(eq(interest.id, id), eq(interest.status, 'pending')))
    .returning({ id: interest.id });
  if (!changed.length) fail(409, 'REQUEST_CLOSED', 'api.requests.closed');
}

interests.post('/:id/decline', async (c) => {
  const id = idParam(c.req.param('id'));
  await withActor(c, (tx) => closeInterest(tx, id, 'declined'));
  return c.body(null, 204);
});

interests.post('/:id/withdraw', async (c) => {
  const id = idParam(c.req.param('id'));
  await withActor(c, (tx) => closeInterest(tx, id, 'withdrawn'));
  return c.body(null, 204);
});

export const connections = new Hono<AppEnv>().use(requireMember);

/** Section 4: either side may end a connection at any time; both lose access to each other's details. */
/**
 * Contact details and social handles (owner, 2 Dec 2026): ask for the other side's, or grant, decline or withdraw
 * your own, one category at a time. The database decides who may (app.request_share, app.decide_share).
 */
connections.post('/:id/shares', async (c) => {
  const id = idParam(c.req.param('id'));
  const input = parse(shareActionSchema, await readJson(c));
  const shares = await withActor(c, async (tx) => {
    if (input.action === 'request') {
      await tx.execute(sql`select app.request_share(${id}, ${input.category}::share_category)`);
    } else {
      const decision = input.action === 'grant' ? 'granted' : input.action === 'decline' ? 'declined' : 'withdrawn';
      await tx.execute(sql`select app.decide_share(${id}, ${input.category}::share_category, ${decision}::share_status)`);
    }
    const [conn] = await tx.select().from(connection).where(eq(connection.id, id));
    const [row] = rows<{ side: string | null }>(await tx.execute(sql`select app.my_side(${id}) as side`));
    if (!conn || !row?.side) fail(404, 'NOT_FOUND', 'api.notFound');
    return connectionShares(tx, id, row.side, other(conn, row.side));
  });
  return c.json(shares);
});

connections.post('/:id/end', async (c) => {
  const id = idParam(c.req.param('id'));
  await withActor(c, (tx) => tx.execute(sql`select app.end_connection(${id})`));
  return c.body(null, 204);
});
