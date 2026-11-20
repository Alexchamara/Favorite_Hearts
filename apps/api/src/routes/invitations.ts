/**
 * The candidate's side of an invitation (OWNER-DECISIONS section 5): someone holding the link can
 * see who invited them, ask for a code at the nominated contact, then accept (signed in) or decline
 * (no account needed). The checks and changes run in reviewed database functions (drizzle/0005).
 */
import { sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { invitationCodeSchema, invitationTokenSchema, type InvitationPreview } from '@fh/shared';
import { fail, parse, readJson, withActor, type AppEnv } from '../http.ts';
import { codeDigest, maskContact, newInvitationCode, tokenDigest } from '../lib/invitation-tokens.ts';
import { rows } from '../lib/profile-view.ts';
import { SmsUnavailableError } from '../messaging/messenger.ts';
import { codeEmail, codeSms } from '../messaging/templates.ts';
import { requireMember } from '../middleware/session.ts';
import { requestLanguage } from '../text.ts';

/** Codes a link can request (each lasts 10 minutes and allows 5 tries). */
export const MAX_CODES_PER_INVITATION = 3;
const CODE_MINUTES = 10;

const tokenBody = z.object({ token: invitationTokenSchema });
type Result = { status: string; channel?: 'email' | 'phone'; contact?: string; profileId?: string };

async function call(c: Context<AppEnv>, query: ReturnType<typeof sql>): Promise<Result> {
  return withActor(c, async (tx) => rows<{ result: Result }>(await tx.execute(query))[0]!.result);
}

function codeProblem(status: string): never {
  switch (status) {
    case 'wrong_code':
      fail(400, 'WRONG_CODE', 'api.invitation.wrongCode');
    case 'code_expired':
      fail(400, 'CODE_EXPIRED', 'api.invitation.codeExpired');
    case 'unauthenticated':
      fail(401, 'UNAUTHENTICATED', 'api.invitation.signInToAccept');
    case 'is_manager':
      fail(409, 'IS_MANAGER', 'api.invitation.isManager');
    case 'already_candidate':
      fail(409, 'ALREADY_CANDIDATE', 'api.invitation.alreadyCandidate');
    case 'has_profile':
      // One profile per account (owner, 20 Nov 2026): this account already manages another one.
      fail(409, 'HAS_PROFILE', 'api.invitation.hasProfile');
    default:
      // One answer for every unusable link, so the token reveals nothing about the invitation.
      fail(404, 'INVITATION_INVALID', 'api.invitation.invalid');
  }
}

export const invitations = new Hono<AppEnv>();

invitations.post('/preview', async (c) => {
  const { token } = parse(tokenBody, await readJson(c));
  const preview = await withActor(c, async (tx) => {
    const [row] = rows<{ preview: { channel: 'email' | 'phone'; contact: string; expiresAt: string; candidateName: string | null; managerName: string | null; relationship: InvitationPreview['relationship'] } | null }>(
      await tx.execute(sql`select app.invitation_preview(${tokenDigest(token)}) as preview`),
    );
    return row?.preview ?? null;
  });
  if (!preview) codeProblem('invalid');
  return c.json<InvitationPreview>({
    candidateName: preview.candidateName,
    managerName: preview.managerName,
    relationship: preview.relationship,
    channel: preview.channel,
    contactHint: maskContact(preview.channel, preview.contact),
    expiresAt: preview.expiresAt,
  });
});

/** Sends a fresh code to the nominated contact (never to an address the requester chooses). */
invitations.post('/code', async (c) => {
  const { token } = parse(tokenBody, await readJson(c));
  const { config, messenger } = c.var.deps;
  const tokenHash = tokenDigest(token);
  const code = newInvitationCode();
  const sent = await withActor(c, async (tx) => {
    const [row] = rows<{ result: Result }>(
      await tx.execute(
        sql`select app.invitation_issue_code(${tokenHash}, ${codeDigest(config.authSecret, tokenHash, code)}, ${MAX_CODES_PER_INVITATION}) as result`,
      ),
    );
    const result = row!.result;
    if (result.status === 'limit') fail(429, 'CODE_LIMIT', 'api.invitation.codeLimit');
    if (result.status !== 'sent') codeProblem(result.status);
    // Sent inside the transaction: if delivery fails, the code is not counted.
    try {
      if (result.channel === 'email') await messenger.sendEmail({ to: result.contact!, ...codeEmail(requestLanguage(c), 'invitation', code, CODE_MINUTES) });
      else await messenger.sendSms({ to: result.contact!, body: codeSms(requestLanguage(c), code, CODE_MINUTES, config.memberAppUrl) });
    } catch (err) {
      if (err instanceof SmsUnavailableError) fail(503, 'SMS_UNAVAILABLE', 'api.invitation.smsUnavailable');
      fail(502, 'SEND_FAILED', 'api.invitation.sendFailed');
    }
    return result;
  });
  return c.json({ channel: sent.channel, contactHint: maskContact(sent.channel!, sent.contact!) });
});

/**
 * Accept as the signed-in account: it becomes the profile's candidate. A wrong code is counted
 * (the function returns, so the count is committed) before the error is reported.
 */
invitations.post('/accept', requireMember, async (c) => {
  const { token, code } = parse(invitationCodeSchema, await readJson(c));
  const tokenHash = tokenDigest(token);
  const result = await call(c, sql`select app.invitation_accept(${tokenHash}, ${codeDigest(c.var.deps.config.authSecret, tokenHash, code)}) as result`);
  if (result.status !== 'accepted') codeProblem(result.status);
  return c.json({ profileId: result.profileId });
});

/** Decline with the code; no account needed. The profile is taken down (spec I06). */
invitations.post('/decline', async (c) => {
  const { token, code } = parse(invitationCodeSchema, await readJson(c));
  const tokenHash = tokenDigest(token);
  const result = await call(c, sql`select app.invitation_decline(${tokenHash}, ${codeDigest(c.var.deps.config.authSecret, tokenHash, code)}) as result`);
  if (result.status !== 'declined') codeProblem(result.status);
  return c.json({ declined: true });
});
