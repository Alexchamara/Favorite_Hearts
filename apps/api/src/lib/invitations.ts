/**
 * Sending a candidate an invitation to their profile (§5): the manager's button (POST /profiles/:id/invitations) and,
 * since 20 Nov 2026, finishing a managed profile's setup with the candidate's email (POST /profiles/:id/finish-setup).
 */
import { and, count, eq, gt, sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { INVITATION_TTL_HOURS, type InvitationSent } from '@fh/shared';
import { invitation, privateContact } from '../db/schema/members.ts';
import { fail, type AppEnv, type Tx } from '../http.ts';
import { invitationLink, newInvitationToken, tokenDigest } from './invitation-tokens.ts';
import type { ProfileRow } from './profile-view.ts';
import { SmsUnavailableError } from '../messaging/messenger.ts';
import { invitationEmail, invitationSms } from '../messaging/templates.ts';
import { requestLanguage } from '../text.ts';

/** Invitations a manager may send per profile in 24 hours (§5: "with a limit on resends"). */
export const MAX_INVITATIONS_PER_DAY = 3;

/**
 * Records and sends one invitation for `row`, which the actor operates. Sending happens inside the transaction: if
 * delivery fails, the invitation is not kept.
 */
export async function issueInvitation(
  c: Context<AppEnv>,
  tx: Tx,
  row: ProfileRow,
  input: { channel: 'email' | 'phone'; contact: string },
): Promise<InvitationSent> {
  const { config, messenger } = c.var.deps;
  const user = c.var.user!;
  if (input.channel === 'phone' && !messenger.smsEnabled) fail(503, 'SMS_UNAVAILABLE', 'api.invite.smsUnavailable');
  // One invitation at a time per profile, so the daily limit cannot be raced.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'invitation:' + row.id}))`);
  if (row.management !== 'manager' || row.candidateUserId) fail(409, 'CANDIDATE_JOINED', 'api.invite.candidateJoined');
  if (row.candidateObjectionAt) fail(409, 'CANDIDATE_OBJECTED', 'api.invite.candidateDeclined');
  // The candidate's email or phone is saved on the profile first (owner, 2 Dec 2026), and the link goes only there.
  const saved = await tx
    .select({ id: privateContact.id })
    .from(privateContact)
    .where(
      and(
        eq(privateContact.profileId, row.id),
        eq(privateContact.person, 'candidate'),
        eq(privateContact.kind, input.channel),
        eq(privateContact.value, input.contact),
      ),
    );
  if (!saved.length) fail(400, 'CANDIDATE_CONTACT_NEEDED', 'api.invite.contactNeeded', { contact: 'api.invite.contactNeeded' });
  const [recent] = await tx
    .select({ n: count() })
    .from(invitation)
    .where(and(eq(invitation.profileId, row.id), gt(invitation.createdAt, sql`now() - interval '24 hours'`)));
  if ((recent?.n ?? 0) >= MAX_INVITATIONS_PER_DAY) {
    fail(429, 'INVITATION_LIMIT', { key: 'api.invite.dailyLimit', vars: { max: MAX_INVITATIONS_PER_DAY } });
  }
  const token = newInvitationToken();
  const [created] = await tx
    .insert(invitation)
    .values({
      profileId: row.id,
      issuedByUserId: user.id,
      channel: input.channel,
      contact: input.contact,
      tokenHash: tokenDigest(token),
      resendNumber: recent?.n ?? 0,
    })
    .returning();
  // The invitation goes out in the language the manager is using (proposed; the candidate has no account yet).
  const language = requestLanguage(c);
  const wording = {
    managerName: user.name || null,
    candidateName: row.displayName,
    link: invitationLink(config.memberAppUrl, token),
    hours: INVITATION_TTL_HOURS,
  };
  try {
    if (input.channel === 'email') await messenger.sendEmail({ to: input.contact, ...invitationEmail(language, wording) });
    else await messenger.sendSms({ to: input.contact, body: invitationSms(language, wording) });
  } catch (err) {
    if (err instanceof SmsUnavailableError) fail(503, 'SMS_UNAVAILABLE', 'api.sms.unavailable');
    fail(502, 'SEND_FAILED', 'api.invite.sendFailed');
  }
  return { channel: created!.channel, contact: created!.contact, expiresAt: created!.expiresAt.toISOString() };
}
