/**
 * Discovery (OWNER-DECISIONS sections 1, 6, 7; owner decision 12 Nov 2026: every signed-in member browses, verified or
 * not; publishing, requests and reports still need verification, drizzle/0016).
 * Filtering happens here, on the server; members never receive a profile they may not see, nor a field
 * outside the member allowlist. Parents' names and contact details appear only after both accept.
 */
import { and, asc, desc, eq, gte, inArray, isNull, lte, notInArray, sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { actingProfileSchema, BOOST_SLOTS, DEFAULT_DISCOVER_SORT, DISCOVER_PAGE_SIZE, DISCOVER_SORTS, discoverQuerySchema, type DiscoverPage, type DiscoverQuery, type DiscoverSort, type MemberCard, type MemberProfileView, type RelationView } from '@fh/shared';
import { connection, interest } from '../db/schema/connections.ts';
import { profile } from '../db/schema/members.ts';
import { fail, isoDate, parse, withActor, type AppEnv, type Tx } from '../http.ts';
import { cardColumns, connectionShares, memberCards, memberProfileView, scalar } from '../lib/member-view.ts';
import { operatedProfile } from '../lib/profile-view.ts';
import { requireMember } from '../middleware/session.ts';

export const discover = new Hono<AppEnv>().use(requireMember);

/**
 * Each sort's key and direction (decision B4). The id breaks ties, so paging never repeats or skips a profile; the
 * cursor carries the sort it belongs to and the last row's key.
 */
const SORT_KEYS: Record<DiscoverSort, { key: SQL; cast: string; dir: 'asc' | 'desc' }> = {
  newest: { key: sql`${profile.firstPublishedAt}`, cast: 'timestamptz', dir: 'desc' },
  // Youngest first: the latest birth date first.
  age_asc: { key: sql`${profile.birthDate}`, cast: 'date', dir: 'desc' },
  age_desc: { key: sql`${profile.birthDate}`, cast: 'date', dir: 'asc' },
  name: { key: sql`lower(${profile.displayName})`, cast: 'text', dir: 'asc' },
  // Profiles abroad have no district; they come after the districts.
  district: { key: sql`coalesce(lower(${profile.region}), '~')`, cast: 'text', dir: 'asc' },
};

/**
 * Boosts (pricing v1.1). In the default sort a page opens with up to three boosted profiles that match the filters; the
 * other sorts take no notice of them. Each list draws its own seed, which orders the boosted profiles, so over many
 * lists every one of them comes first equally often. The cursor keeps the seed and who was shown (`b`): a boosted
 * profile appears once in a list, in a slot or, if its place in the sort comes up sooner, there like any other. After
 * MAX_SHOWN slots a list has no more, which keeps the cursor short.
 */
const MAX_SHOWN = 60;
const cursorSchema = z.object({
  s: z.enum(DISCOVER_SORTS),
  k: z.string().max(200),
  id: z.uuid(),
  seed: z.uuid(),
  b: z.array(z.uuid()).max(MAX_SHOWN),
});
type Cursor = z.infer<typeof cursorSchema>;
const encodeCursor = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString('base64url');
function decodeCursor(value: string, sort: DiscoverSort) {
  try {
    const cursor = cursorSchema.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
    if (cursor.s !== sort) throw new Error('another sort');
    return cursor;
  } catch {
    return fail(400, 'VALIDATION', 'api.discover.pageExpired', { cursor: 'validation.invalid' });
  }
}

/** A search term inside LIKE, with % and _ taken literally. */
const likeTerm = (text: string) => `%${text.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;

/** Whether the list is shown under the Featured carousel: without a search or filter (the app hides it with one). */
const isWholeList = ({ sort: _sort, cursor: _cursor, ...filters }: DiscoverQuery) => Object.values(filters).every((value) => value === undefined);

discover.get('/', async (c) => {
  const q = parse(discoverQuerySchema, c.req.query());
  const page = await withActor(c, async (tx): Promise<DiscoverPage> => {
    const where: (SQL | undefined)[] = [
      eq(profile.status, 'published'),
      isNull(profile.moderationHiddenAt),
      sql`not app.operates_profile(${profile.id})`,
      q.gender ? eq(profile.gender, q.gender) : undefined,
      q.ageMin !== undefined ? sql`${profile.birthDate} <= current_date - make_interval(years => ${q.ageMin}::int)` : undefined,
      q.ageMax !== undefined ? sql`${profile.birthDate} > current_date - make_interval(years => ${q.ageMax + 1}::int)` : undefined,
      q.countryCode ? eq(profile.countryCode, q.countryCode) : undefined,
      q.religion ? eq(profile.religion, q.religion) : undefined,
      q.maritalStatus ? eq(profile.maritalStatus, q.maritalStatus) : undefined,
      q.heightMin !== undefined ? gte(profile.heightCm, q.heightMin) : undefined,
      q.heightMax !== undefined ? lte(profile.heightCm, q.heightMax) : undefined,
      // Section 6: caste filters only match profiles that consented to show it.
      q.caste ? sql`lower(${profile.caste}) = lower(${q.caste}) and ${profile.casteConsentedAt} is not null` : undefined,
      // Decision B4: text search over what cards show (first name, city, occupation), location modes, culture.
      q.q
        ? sql`(${profile.displayName} ilike ${likeTerm(q.q)} or ${profile.city} ilike ${likeTerm(q.q)} or ${profile.occupation} ilike ${likeTerm(q.q)})`
        : undefined,
      q.location === 'sri_lanka' ? eq(profile.countryCode, 'LK') : undefined,
      q.location === 'sri_lanka' && q.regions?.length ? inArray(sql`lower(${profile.region})`, q.regions.map((region) => region.toLowerCase())) : undefined,
      q.location === 'abroad' ? sql`${profile.countryCode} <> 'LK'` : undefined,
      q.location === 'abroad' && q.countries?.length ? inArray(profile.countryCode, q.countries) : undefined,
      q.diet ? eq(profile.diet, q.diet) : undefined,
      q.smoking ? eq(profile.smoking, q.smoking) : undefined,
      q.drinking ? eq(profile.drinking, q.drinking) : undefined,
      q.childrenPlan ? eq(profile.childrenPlan, q.childrenPlan) : undefined,
      q.familyInvolvement ? eq(profile.familyInvolvement, q.familyInvolvement) : undefined,
      q.communityOpenness ? eq(profile.communityOpenness, q.communityOpenness) : undefined,
      q.motherTongue ? sql`lower(${profile.motherTongue}) = lower(${q.motherTongue})` : undefined,
      q.timeline ? eq(profile.timeline, q.timeline) : undefined,
      q.relocation ? eq(profile.relocation, q.relocation) : undefined,
      q.languages?.length ? sql`${profile.languages} && ${sql`ARRAY[${sql.join(q.languages.map((l) => sql`${l}`), sql`, `)}]::text[]`}` : undefined,
      q.selfieVerified ? sql`app.selfie_verified(${profile.id})` : undefined,
      // A Featured profile is in the carousel above this list, so not in the list as well.
      isWholeList(q) ? sql`${profile.id} not in (select app.featured_profiles())` : undefined,
    ];
    const sort: DiscoverSort = q.sort ?? DEFAULT_DISCOVER_SORT;
    const { key, cast, dir } = SORT_KEYS[sort];
    const after = q.cursor ? decodeCursor(q.cursor, sort) : null;
    if (after) {
      // Also for the slots: who comes earlier in the sort was on an earlier page.
      where.push(
        dir === 'desc'
          ? sql`(${key}, ${profile.id}) < (${after.k}::${sql.raw(cast)}, ${after.id}::uuid)`
          : sql`(${key}, ${profile.id}) > (${after.k}::${sql.raw(cast)}, ${after.id}::uuid)`,
      );
      if (after.b.length > 0) where.push(notInArray(profile.id, after.b));
    }
    const seed = after?.seed ?? randomUUID();
    const slots = sort === DEFAULT_DISCOVER_SORT ? Math.min(BOOST_SLOTS, MAX_SHOWN - (after?.b.length ?? 0)) : 0;
    const boosted =
      slots > 0
        ? await tx
            .select(cardColumns)
            .from(profile)
            .where(and(...where, sql`${profile.id} in (select app.boosted_profiles())`))
            .orderBy(sql`md5(${seed}::text || ${profile.id}::text)`)
            .limit(slots)
        : [];
    if (boosted.length > 0) where.push(notInArray(profile.id, boosted.map((row) => row.id)));
    const places = DISCOVER_PAGE_SIZE - boosted.length;
    const found = await tx
      .select({ ...cardColumns, sortKey: sql<string | null>`(${key})::text` })
      .from(profile)
      .where(and(...where))
      .orderBy(dir === 'desc' ? sql`${key} desc nulls last` : sql`${key} asc nulls last`, dir === 'desc' ? desc(profile.id) : asc(profile.id))
      .limit(places + 1);
    const shown = found.slice(0, places);
    const last = shown.at(-1);
    // The label belongs to the slots: a boosted profile in its ordinary place looks like any other.
    const tiered = (cards: MemberCard[], inSlot: boolean) =>
      cards.map((card): MemberCard => (inSlot ? { ...card, tier: 'boosted' } : card.tier === 'boosted' ? { ...card, tier: 'standard' } : card));
    return {
      profiles: [...tiered(await memberCards(c, tx, boosted), true), ...tiered(await memberCards(c, tx, shown), false)],
      nextCursor:
        found.length > places && last?.sortKey
          ? encodeCursor({ s: sort, k: last.sortKey, id: last.id, seed, b: [...(after?.b ?? []), ...boosted.map((row) => row.id)] })
          : null,
    };
  });
  return c.json(page);
});

/** Discover's Featured carousel (owner, 2 Dec 2026): profiles the owner features now that this member may see. */
discover.get('/featured', async (c) => {
  const page = await withActor(c, async (tx): Promise<DiscoverPage> => {
    const found = await tx
      .select(cardColumns)
      .from(profile)
      .where(
        and(
          sql`${profile.id} in (select app.featured_profiles())`,
          eq(profile.status, 'published'),
          isNull(profile.moderationHiddenAt),
          sql`not app.operates_profile(${profile.id})`,
        ),
      );
    return { profiles: await memberCards(c, tx, found), nextCursor: null };
  });
  return c.json(page);
});

/**
 * Where the acting profile stands with `target`. Without a plan: whether the two are connected (connections stay, and
 * can be ended), and nothing about requests.
 */
async function relation(tx: Tx, acting: string, target: string): Promise<RelationView> {
  const base: RelationView = { actingProfileId: acting, connectionId: null, latestInterest: null, cooldownUntil: null, canSend: false, reason: null };
  if (!(await scalar<boolean>(tx, sql`app.can_manage_interests(${acting})`))) return { ...base, reason: 'not_allowed' };
  const [low, high] = [acting, target].sort() as [string, string];
  const [active] = await tx
    .select({ id: connection.id })
    .from(connection)
    .where(and(eq(connection.profileLow, low), eq(connection.profileHigh, high), isNull(connection.endedAt)));
  if (!(await scalar<boolean>(tx, sql`app.has_active_entitlement(${acting})`))) {
    return active ? { ...base, connectionId: active.id, reason: 'connected' } : { ...base, reason: 'no_plan' };
  }
  const [latest] = await tx
    .select()
    .from(interest)
    .where(and(eq(interest.pairLow, low), eq(interest.pairHigh, high)))
    .orderBy(desc(interest.createdAt))
    .limit(1);
  const cooldownUntil = isoDate(await scalar<string | null>(tx, sql`app.pair_cooldown_until(${acting}, ${target})`));
  const published = await scalar<boolean>(tx, sql`exists (select 1 from profile where id = ${acting} and status = 'published' and moderation_hidden_at is null)`);
  const reason: RelationView['reason'] = !published
    ? 'not_published'
    : active
      ? 'connected'
      : latest?.status === 'pending'
        ? 'pending'
        : cooldownUntil && new Date(cooldownUntil) > new Date()
          ? 'cooldown'
          : null;
  return {
    actingProfileId: acting,
    connectionId: active?.id ?? null,
    latestInterest: latest
      ? { id: latest.id, direction: latest.senderProfileId === acting ? 'sent' : 'received', status: latest.status, createdAt: latest.createdAt }
      : null,
    cooldownUntil,
    canSend: reason === null,
    reason,
  };
}

/**
 * One member's profile. Opening it through a connection shows contact details and the unblurred gallery, and each such
 * viewing is logged with the same read (pricing v1.1). `?for=compare` is the Compare window, which shows neither: it
 * gets neither, and logs nothing.
 */
discover.get('/:id', async (c) => {
  const id = parse(z.uuid({ error: 'api.profile.notFound' }), c.req.param('id'));
  const as = c.req.query('as') === undefined ? null : parse(actingProfileSchema, c.req.query('as'));
  const comparing = c.req.query('for') === 'compare';
  const view = await withActor(c, async (tx): Promise<MemberProfileView> => {
    const [row] = await tx.select().from(profile).where(and(eq(profile.id, id), sql`not app.operates_profile(${profile.id})`));
    if (!row) fail(404, 'NOT_FOUND', 'api.profile.unavailable');
    if (as) await operatedProfile(tx, as);
    const base = await memberProfileView(c, tx, row);
    if (comparing) return { ...base, photos: [], contacts: null, contactsHidden: null, relation: null, shares: null };
    await tx.execute(sql`select app.log_private_view(${id})`);
    const connected = base.family.namesShown;
    const hasPlan = as ? await scalar<boolean>(tx, sql`app.has_active_entitlement(${as})`) : true;
    const rel = as ? await relation(tx, as, id) : null;
    return {
      ...base,
      contactsHidden: base.contacts ? null : !connected ? 'not_connected' : hasPlan ? 'not_allowed' : 'plan_needed',
      relation: rel,
      shares: as && rel?.connectionId ? await connectionShares(tx, rel.connectionId, as, id) : null,
    };
  });
  return c.json(view);
});
