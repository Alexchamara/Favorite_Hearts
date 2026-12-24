/**
 * Invite the candidate (owner, 2 Dec 2026; renamed and headed "{name}’s contact information" in the owner's review
 * notes of 7 Dec 2026, where the saved email and mobile also became editable), on Trust & access under the manager's own checks: the manager saves the
 * candidate's email and/or phone on the profile (if not there already), then prepares the invitation link and confirms
 * where it goes, by email (preferred) or SMS. The link opens the candidate's own workspace: their checks, then what the
 * manager may do. The server sends a link only to a contact saved here (api.invite.contactNeeded).
 */
import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Mail, MessageSquare, Pencil, Send } from 'lucide-react';
import { toast } from 'sonner';
import type { ContactView, InvitationSent, ProfileView } from '@fh/shared';
import { PhoneField, TextField } from '@/components/form/fields';
import { HelpNote } from '@/components/help-note';
import { Notice } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ApiError, errorMessage, patch, post } from '@/lib/api';
import { formatWhen as when } from '@/lib/format';
import { keys, useHealth } from '@/lib/queries';
import { queryClient } from '@/lib/query-client';
import { say, useI18n } from '@/lib/i18n';

const refresh = (profile: ProfileView) => queryClient.invalidateQueries({ queryKey: keys.profile(profile.id) });

export function CandidateInviting({ profile }: { profile: ProfileView }) {
  const { t, rich } = useI18n();
  const { candidate, invitation } = profile;
  const saved = (kind: 'email' | 'phone') =>
    profile.contacts.find((contact): contact is ContactView => contact.person === 'candidate' && contact.kind === kind) ?? null;
  const email = saved('email');
  const phone = saved('phone');
  const [open, setOpen] = useState(false);
  const name = profile.fields.displayName ?? t('account.dialog.theCandidate');

  return (
    <section className="m-surface m-trust-section" id="invite" aria-labelledby="invite-title">
      <span className="m-kicker uppercase">{t('candidateInvite.kicker')}</span>
      <h2 id="invite-title">{t('candidateInvite.contactTitle', { name })}</h2>
      {candidate.joined ? (
        <p>
          {candidate.confirmedAt
            ? t('people.candidate.joinedOn', { name, date: when(candidate.confirmedAt) })
            : t('people.candidate.joined', { name })}
        </p>
      ) : candidate.objectedAt ? (
        <Notice tone="warning" title={t('people.declined.title')}>
          {t('people.declined.body')}
        </Notice>
      ) : (
        <>
          <p>
            {t('candidateInvite.body')}{' '}
            <HelpNote label={t('candidateInvite.help.label')}>{t('candidateInvite.help.body', { name })}</HelpNote>
          </p>
          <div className="m-invite-contacts">
            <SavedOrAdd profile={profile} kind="email" contact={email} />
            <SavedOrAdd profile={profile} kind="phone" contact={phone} />
          </div>
          {invitation && (
            <p className="mt-3 text-sm">
              {rich(
                invitation.state === 'waiting'
                  ? 'people.invitation.waiting'
                  : invitation.state === 'expired'
                    ? 'people.invitation.expired'
                    : invitation.state === 'replaced'
                      ? 'people.invitation.replaced'
                      : 'people.invitation.used',
                { strong: (words) => <strong>{words}</strong> },
                { contact: invitation.contact, date: when(invitation.expiresAt) },
              )}
            </p>
          )}
          {!email && !phone && <p className="m-small-print">{t('candidateInvite.needContact')}</p>}
          <Button className="mt-4 h-11 self-start" disabled={!email && !phone} onClick={() => setOpen(true)}>
            <Send aria-hidden="true" />
            {t(invitation ? 'inviteForm.newTitle' : 'candidateInvite.prepare')}
          </Button>
          <SendDialog profile={profile} email={email} phone={phone} open={open} onClose={() => setOpen(false)} />
        </>
      )}
    </section>
  );
}

/**
 * One of the candidate's two ways in: shown once saved, with Edit to correct it (then Save or Cancel), or a field to
 * save it now. A corrected value is no longer verified; an invitation already sent keeps going to the old one.
 */
function SavedOrAdd({ profile, kind, contact }: { profile: ProfileView; kind: 'email' | 'phone'; contact: ContactView | null }) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      contact
        ? patch<ContactView>(`/profiles/${profile.id}/contacts/${contact.id}`, { value })
        : post<ContactView>(`/profiles/${profile.id}/contacts`, { person: 'candidate', kind, value }),
    onSuccess: async () => {
      setValue('');
      setEditing(false);
      toast.success(say(contact ? 'contacts.updated' : 'contacts.added'));
      await refresh(profile);
    },
  });
  const label = t(kind === 'email' ? 'inviteForm.candidateEmail' : 'inviteForm.candidateMobile');
  if (contact && !editing) {
    return (
      <div className="m-invite-contact">
        {kind === 'email' ? <Mail size={18} aria-hidden="true" /> : <MessageSquare size={18} aria-hidden="true" />}
        <div>
          <small>{label}</small>
          <strong className="break-all">{contact.value}</strong>
        </div>
        {profile.me.canEdit && (
          <Button
            type="button"
            variant="outline"
            className="m-invite-edit"
            aria-label={t('candidateInvite.edit', { what: label })}
            onClick={() => {
              setValue(contact.value);
              setEditing(true);
            }}
          >
            <Pencil aria-hidden="true" />
            {t('common.edit')}
          </Button>
        )}
      </div>
    );
  }
  const failure = save.error instanceof ApiError ? (save.error.fields.value ?? save.error.message) : save.error ? errorMessage(save.error) : undefined;
  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }
  function cancel() {
    setEditing(false);
    setValue('');
    save.reset();
  }
  return (
    <form className="m-invite-add" onSubmit={submit}>
      {kind === 'email' ? (
        <TextField label={label} type="email" value={value} onChange={setValue} error={failure} />
      ) : (
        <PhoneField label={label} value={value} onChange={setValue} error={failure} />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="outline" className="h-11" disabled={save.isPending || !value.trim() || value.trim() === contact?.value}>
          {t('candidateInvite.save')}
        </Button>
        {editing && (
          <Button type="button" variant="ghost" className="h-11" onClick={cancel}>
            {t('common.cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}

/** The confirmation: where the link goes. Email first (the owner's preference); SMS once the service sends it. */
function SendDialog({
  profile,
  email,
  phone,
  open,
  onClose,
}: {
  profile: ProfileView;
  email: ContactView | null;
  phone: ContactView | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const sms = useHealth().data?.sms ?? false;
  const send = useMutation({
    mutationFn: (to: { channel: 'email' | 'phone'; contact: string }) => post<InvitationSent>(`/profiles/${profile.id}/invitations`, to),
    onSuccess: async (sent) => {
      toast.success(say('inviteForm.sent', { contact: sent.contact }));
      onClose();
      await refresh(profile);
    },
  });
  return (
    <Dialog open={open} onOpenChange={(next) => !next && (onClose(), send.reset())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('candidateInvite.confirm.title')}</DialogTitle>
          <DialogDescription>{t('inviteForm.body')}</DialogDescription>
        </DialogHeader>
        {send.isError && <Notice tone="error">{errorMessage(send.error)}</Notice>}
        {phone && !sms && <p className="text-sm text-muted-foreground">{t('inviteForm.smsUnavailable')}</p>}
        <DialogFooter className="flex-wrap gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          {phone && (
            <Button variant="outline" disabled={!sms || send.isPending} onClick={() => send.mutate({ channel: 'phone', contact: phone.value })}>
              <MessageSquare aria-hidden="true" />
              {t('candidateInvite.confirm.sms', { contact: phone.value })}
            </Button>
          )}
          {email && (
            <Button disabled={send.isPending} onClick={() => send.mutate({ channel: 'email', contact: email.value })}>
              <Mail aria-hidden="true" />
              {t('candidateInvite.confirm.email', { contact: email.value })}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
