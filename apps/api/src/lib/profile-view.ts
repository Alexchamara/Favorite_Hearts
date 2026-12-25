/**
 * The profile as its own operators (candidate or manager) see it. Built from an explicit allowlist:
 * never serialise a database row directly (spec 4.4, G28).
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import type { BadgeKey, BadgeState, Badges, ContactView, InvitationState, ProfileFields, ProfileView } from '@fh/shared';
import { invitation, privateContact, profile } from '../db/schema/members.ts';
import { fail, type Tx } from '../http.ts';

export type ProfileRow = typeof profile.$inferSelect;
type ContactRow = typeof privateContact.$inferSelect;

/** Fields a profile needs before it can be published (spec 5.2–5.3; city optional since 20 Nov 2026). */
const REQUIRED = [
  'displayName',
  'gender',
  'birthDate',
  'countryCode',
  'occupation',
  'education',
  'heightCm',
  'maritalStatus',
  'bio',
  'adultDeclaredAt',
] as const satisfies readonly (keyof ProfileRow)[];

export function missingForPublication(row: ProfileRow, contacts: ContactRow[]): string[] {
  const missing: string[] = REQUIRED.filter((key) => row[key] === null || row[key] === undefined);
  // People connect through shared contact details, so a published profile needs a phone number.
  if (!contacts.some((contact) => contact.kind === 'phone')) missing.push('contactPhone');
  return missing;
}

export const rows = <T>(result: unknown): T[] => (result as { rows: T[] }).rows;

/** The profile if the actor operates it (candidate or active manager); 404 otherwise. */
export async function operatedProfile(tx: Tx, id: string): Promise<ProfileRow> {
  const [row] = await tx
    .select()
    .from(profile)
    .where(and(eq(profile.id, id), sql`app.operates_profile(${profile.id})`));
  if (!row) fail(404, 'NOT_FOUND', 'api.profile.notFound');
  return row;
}

export async function actorRights(tx: Tx, id: string) {
  const [rights] = rows<{ can_edit: boolean; can_manage_interests: boolean; can_change_photos: boolean }>(
    await tx.execute(
      sql`select app.can_edit_profile(${id}) as can_edit, app.can_manage_interests(${id}) as can_manage_interests,
                 app.can_change_photos(${id}) as can_change_photos`,
    ),
  );
  return {
    canEdit: Boolean(rights?.can_edit),
    canManageInterests: Boolean(rights?.can_manage_interests),
    canUploadPhotos: Boolean(rights?.can_change_photos),
  };
}

type People = Pick<ProfileView, 'manager' | 'publisher'> & { candidateJoined: boolean };

export async function profilePeople(tx: Tx, id: string): Promise<People> {
  const [row] = rows<{ people: People }>(await tx.execute(sql`select app.profile_people(${id}) as people`));
  return row!.people;
}

type BadgeRow = {
  manager_verified: boolean;
  candidate_consent_verified: boolean;
  candidate_verified: boolean;
  candidate_identity_verified: boolean;
  states: Record<BadgeKey, BadgeState> | null;
};

const NO_STATES: Record<BadgeKey, BadgeState> = {
  managerVerified: 'not_submitted',
  candidateConsentVerified: 'not_submitted',
  candidateVerified: 'not_submitted',
  candidateIdentityVerified: 'not_submitted',
};

/** The earned badges, and (for the profile's own people) each badge's state. */
export async function profileBadges(tx: Tx, id: string): Promise<{ badges: Badges; states: Record<BadgeKey, BadgeState> }> {
  const [row] = rows<BadgeRow>(await tx.execute(sql`select * from app.profile_badges(${id})`));
  return {
    badges: {
      managerVerified: Boolean(row?.manager_verified),
      candidateConsentVerified: Boolean(row?.candidate_consent_verified),
      candidateVerified: Boolean(row?.candidate_verified),
      candidateIdentityVerified: Boolean(row?.candidate_identity_verified),
    },
    states: row?.states ?? NO_STATES,
  };
}

export function contactView(contact: ContactRow, management: ProfileRow['management']): ContactView {
  return {
    id: contact.id,
    person: contact.person,
    kind: contact.kind,
    platform: contact.platform,
    value: contact.value,
    verified: contact.verifiedAt !== null,
    // OWNER-DECISIONS section 4: on a guardian-managed profile, the candidate's phone is labelled until they confirm it.
    notVerifiedByCandidate: management === 'manager' && contact.person === 'candidate' && contact.kind === 'phone' && contact.verifiedAt === null,
    shareWithConnections: contact.shareWithConnections,
  };
}

export async function invitationStatus(tx: Tx, id: string): Promise<ProfileView['invitation']> {
  const [latest] = await tx
    .select()
    .from(invitation)
    .where(eq(invitation.profileId, id))
    .orderBy(sql`${invitation.createdAt} desc`)
    .limit(1);
  if (!latest) return null;
  const state: InvitationState = latest.consumedAt
    ? 'used'
    : latest.supersededAt
      ? 'replaced'
      : latest.expiresAt.getTime() <= Date.now()
        ? 'expired'
        : 'waiting';
  return { state, channel: latest.channel, contact: latest.contact, sentAt: latest.createdAt, expiresAt: latest.expiresAt };
}

/** Everything the profile's own operators may see, for the actor `userId`. */
export async function ownProfileView(tx: Tx, id: string, userId: string): Promise<ProfileView> {
  const row = await operatedProfile(tx, id);
  const [contacts, people, { badges, states: badgeStates }, rights] = [
    await tx.select().from(privateContact).where(eq(privateContact.profileId, id)).orderBy(asc(privateContact.createdAt)),
    await profilePeople(tx, id),
    await profileBadges(tx, id),
    await actorRights(tx, id),
  ];
  const isCandidate = row.candidateUserId === userId;
  const missing = missingForPublication(row, contacts);
  return {
    id: row.id,
    management: row.management,
    status: row.status,
    version: row.version,
    firstPublishedAt: row.firstPublishedAt,
    coverPublic: row.coverPublic,
    showSocialLinks: row.showSocialLinks,
    fields: {
      displayName: row.displayName,
      gender: row.gender,
      birthDate: row.birthDate,
      countryCode: row.countryCode,
      region: row.region,
      city: row.city,
      occupation: row.occupation,
      education: row.education,
      heightCm: row.heightCm,
      maritalStatus: row.maritalStatus,
      religion: row.religion,
      languages: row.languages,
      motherTongue: row.motherTongue,
      bio: row.bio,
      familyStory: row.familyStory,
      values: row.values as ProfileFields['values'],
      hobbies: row.hobbies,
      timeline: row.timeline,
      relocation: row.relocation,
      motherName: row.motherName,
      motherOccupation: row.motherOccupation,
      fatherName: row.fatherName,
      fatherOccupation: row.fatherOccupation,
      sisters: row.sisters,
      brothers: row.brothers,
      incomeRange: row.incomeRange,
      caste: row.caste ? { value: row.caste, consentedAt: row.casteConsentedAt } : null,
      communityOpenness: row.communityOpenness,
      diet: row.diet,
      smoking: row.smoking,
      drinking: row.drinking,
      childrenPlan: row.childrenPlan,
      familyInvolvement: row.familyInvolvement,
      horoscopeImportance: row.horoscopeImportance,
      openToHoroscope: row.openToHoroscope,
      adultDeclaredAt: row.adultDeclaredAt,
    },
    me: { role: isCandidate ? ('candidate' as const) : ('manager' as const), ...rights },
    candidate: {
      joined: people.candidateJoined,
      confirmedAt: row.candidateConfirmedAt,
      objectedAt: row.candidateObjectionAt,
    },
    manager: people.manager,
    publisher: people.publisher,
    badges,
    badgeStates,
    contacts: contacts.map((contact) => contactView(contact, row.management)),
    invitation: isCandidate ? null : await invitationStatus(tx, id),
    missing,
    setupCompletedAt: row.setupCompletedAt,
    // Without its manager, it waits for its candidate to take it over, who then publishes it (drizzle/0053).
    publishPending: Boolean(row.setupCompletedAt) && row.status === 'draft' && (row.management === 'self' || people.manager !== null),
  };
}
