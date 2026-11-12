/**
 * Team (owner only; docs/ADMIN-PANEL-PLAN.md, phase admin-3): who has staff access, the one backup reviewer's
 * invitation, and what to do when they lose a device or leave. Every change asks for a reason, needs a fresh passkey
 * or code, is logged, and emails the security mailbox. The owner's own account is changed with the developer.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { TextAreaField, TextField } from '@/components/form/fields';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { formatWhen } from '@/lib/format';
import { Card, Loading, Notice } from '@admin/components/shell';
import { del, errorMessage, post } from '@admin/lib/api';
import { keys, useTeam, useTeamSessions, type TeamMember } from '@admin/lib/queries';
import { queryClient } from '@admin/lib/query-client';
import { Empty } from './Empty';

const ROLE = { owner: 'Owner', backup_reviewer: 'Backup reviewer' } as const;
const refresh = () => queryClient.invalidateQueries({ queryKey: keys.team });

export function TeamAdmin() {
  const team = useTeam();
  const [link, setLink] = useState<{ link: string; expiresAt: string; for: string } | null>(null);
  if (team.isPending) return <Loading />;
  if (team.isError) return <Notice tone="error">{errorMessage(team.error)}</Notice>;
  const { staff, invites } = team.data;
  const backupActive = staff.some((member) => member.role === 'backup_reviewer' && !member.revokedAt);
  return (
    <div className="flex flex-col gap-6">
      {link && <InviteLink {...link} onClose={() => setLink(null)} />}
      <Card>
        <h3>Staff with access</h3>
        <p>The owner and one trusted backup reviewer (section 10). Removing access ends their sessions at once.</p>
        {staff.map((member) => (
          <StaffRow key={member.userId} member={member} onLink={setLink} />
        ))}
      </Card>
      <Card>
        <h3>Invite the backup reviewer</h3>
        {backupActive || invites.length ? (
          <>
            <p>There is one backup reviewer at a time. Withdraw the invitation or remove their access to invite someone else.</p>
            {invites.map((invite) => (
              <div className="m-person-row" key={invite.id}>
                <div className="m-row-copy">
                  <strong>{invite.name}</strong>
                  <p>
                    {invite.email} · invited {formatWhen(invite.createdAt)} · link works until {formatWhen(invite.expiresAt)}
                  </p>
                </div>
                <WithdrawInvite id={invite.id} />
              </div>
            ))}
          </>
        ) : (
          <InviteForm onLink={setLink} />
        )}
      </Card>
    </div>
  );
}

function StaffRow({ member, onLink }: { member: TeamMember; onLink: (link: { link: string; expiresAt: string; for: string }) => void }) {
  const manageable = member.role === 'backup_reviewer' && !member.revokedAt && !member.you;
  const facts = [
    ROLE[member.role],
    member.revokedAt ? `access removed ${formatWhen(member.revokedAt)}` : member.twoFactorEnabled ? 'two-step login on' : 'two-step login not set up',
    !member.revokedAt && `${member.passkeys} passkey${member.passkeys === 1 ? '' : 's'}`,
    !member.revokedAt && `${member.activeSessions} signed-in session${member.activeSessions === 1 ? '' : 's'}`,
    member.lastSignInAt ? `last signed in ${formatWhen(member.lastSignInAt)}` : 'not signed in yet',
  ].filter(Boolean);
  return (
    <div className="m-person-row">
      <div className="m-row-copy">
        <strong>
          {member.name}
          {member.you && ' (you)'}
        </strong>
        <p>
          {member.email} · {facts.join(' · ')}
        </p>
      </div>
      {manageable && (
        <div className="flex flex-wrap gap-2">
          <SessionsButton member={member} />
          <ReasonAction
            label="Reset two-step login"
            title={`Reset ${member.name}'s two-step login?`}
            explain="For a lost or stolen phone. Their authenticator app, backup codes, passkeys and sessions stop working, and you get a new invitation link to give them, where they set everything up again."
            run={(reason) => post<{ link: string; expiresAt: string }>(`/team/${member.userId}/reset`, { reason })}
            done={(result) => {
              onLink({ ...result, for: member.name });
              toast.success('Two-step login reset. Give them the new link.');
            }}
          />
          <ReasonAction
            label="Remove access"
            title={`Remove ${member.name}'s access?`}
            explain="Their sessions end at once and they cannot sign in again. Use this the day they leave."
            destructive
            run={(reason) => post(`/team/${member.userId}/revoke`, { reason })}
            done={() => toast.success('Access removed.')}
          />
        </div>
      )}
    </div>
  );
}

function InviteForm({ onLink }: { onLink: (link: { link: string; expiresAt: string; for: string }) => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const invite = useMutation({
    mutationFn: () => post<{ link: string; expiresAt: string }>('/team/invites', { email, name }),
    onSuccess: async (result) => {
      onLink({ ...result, for: name });
      setEmail('');
      setName('');
      await refresh();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    invite.mutate();
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={submit}>
      <p>
        They get a link that works once, for 24 hours. On it they choose their own password and set up two-step login.
        Use an email address that is not a member account.
      </p>
      {invite.isError && <Notice tone="error">{errorMessage(invite.error)}</Notice>}
      <TextField label="Their name" value={name} onChange={setName} autoComplete="off" />
      <TextField label="Their email" type="email" value={email} onChange={setEmail} autoComplete="off" />
      <Button type="submit" className="h-11 self-start" disabled={invite.isPending || !email.trim() || !name.trim()}>
        Make the invitation link
      </Button>
    </form>
  );
}

/** The link is shown once: copy it now and give it to the person directly. */
function InviteLink({ link, expiresAt, for: person, onClose }: { link: string; expiresAt: string; for: string; onClose: () => void }) {
  // It appears above the lists: bring it into view and to the keyboard at once, so it is not missed.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    box.current?.focus({ preventScroll: true });
  }, [link]);
  const copy = async () => {
    await navigator.clipboard.writeText(link);
    toast.success('Link copied.');
  };
  return (
    <div ref={box} tabIndex={-1} className="outline-none">
    <Notice tone="warning" title={`Invitation link for ${person}`}>
      <p>Shown once. Give it to them directly (in person or a private message), not through a shared inbox. It works once, until {formatWhen(expiresAt)}.</p>
      <code className="mt-2 block break-all font-mono text-sm" data-testid="invite-link">
        {link}
      </code>
      <div className="mt-3 flex gap-2">
        <Button className="h-10" onClick={() => void copy()}>
          <Copy size={15} aria-hidden="true" />
          Copy link
        </Button>
        <Button variant="outline" className="h-10" onClick={onClose}>
          Done
        </Button>
      </div>
    </Notice>
    </div>
  );
}

function WithdrawInvite({ id }: { id: string }) {
  const withdraw = useMutation({ mutationFn: () => del(`/team/invites/${id}`), onSuccess: refresh });
  return (
    <button type="button" className="m-btn m-secondary" disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>
      Withdraw
    </button>
  );
}

/** A change that needs a written reason (kept in the audit trail and the alert). */
function ReasonAction<T>({
  label,
  title,
  explain,
  run,
  done,
  destructive,
}: {
  label: string;
  title: string;
  explain: string;
  run: (reason: string) => Promise<T>;
  done: (result: T) => void;
  destructive?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const action = useMutation({
    mutationFn: () => run(reason.trim()),
    onSuccess: async (result) => {
      setOpen(false);
      setReason('');
      done(result);
      await refresh();
    },
  });
  return (
    <>
      <button type="button" className="m-btn m-secondary" onClick={() => setOpen(true)}>
        {label}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{explain}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            {action.isError && <Notice tone="error">{errorMessage(action.error)}</Notice>}
            <TextAreaField label="Reason (kept in the audit trail)" rows={3} maxLength={300} value={reason} onChange={setReason} />
            <Button variant={destructive ? 'destructive' : 'default'} className="h-11 self-start" disabled={action.isPending || reason.trim().length < 3} onClick={() => action.mutate()}>
              {label}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function SessionsButton({ member }: { member: TeamMember }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="m-btn m-secondary" onClick={() => setOpen(true)}>
        Sessions
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{member.name}'s sessions</DialogTitle>
            <DialogDescription>Each browser where they are signed in to the admin site.</DialogDescription>
          </DialogHeader>
          {open && <SessionsList member={member} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function SessionsList({ member }: { member: TeamMember }) {
  const sessions = useTeamSessions(member.userId);
  if (sessions.isPending) return <Loading />;
  if (sessions.isError) return <Notice tone="error">{errorMessage(sessions.error)}</Notice>;
  return (
    <div className="flex flex-col gap-3">
      {sessions.data.length === 0 ? (
        <Empty title="Not signed in anywhere." text="Their sessions appear here while they are signed in." />
      ) : (
        sessions.data.map((row) => (
          <div className="m-person-row" key={row.id}>
            <div className="m-row-copy">
              <strong>{(row.browser ?? 'Unknown browser').slice(0, 70)}</strong>
              <p>
                Signed in {formatWhen(row.createdAt)} with {row.factor ?? 'unknown'} · last active {formatWhen(row.lastActiveAt)} · network {row.network ?? 'unknown'}
              </p>
            </div>
          </div>
        ))
      )}
      {sessions.data.length > 0 && (
        <ReasonAction
          label="Sign them out everywhere"
          title={`Sign ${member.name} out everywhere?`}
          explain="Every session they have ends now. They can sign in again with their passkey or code."
          run={(reason) => post<{ ended: number }>(`/team/${member.userId}/sessions/end`, { reason })}
          done={async (result) => {
            toast.success(`${result.ended} session${result.ended === 1 ? '' : 's'} ended.`);
            await queryClient.invalidateQueries({ queryKey: keys.teamSessions(member.userId) });
          }}
        />
      )}
    </div>
  );
}
