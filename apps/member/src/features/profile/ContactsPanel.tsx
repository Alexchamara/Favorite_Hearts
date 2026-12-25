/**
 * Private contacts (OWNER-DECISIONS section 4): never shown in discovery; shared with a connection
 * only after both sides accept, while the viewer's plan is active. Once the candidate has joined,
 * only they decide what is shared. Social handles have one switch for all of them (pricing v1.1).
 */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useLocation } from 'react-router';
import { toast } from 'sonner';
import { contactSchema, MAX_SOCIAL_LINKS, type ContactInput, type ContactView, type ProfileView } from '@fh/shared';
import { PhoneField, SelectField, TextField } from '@/components/form/fields';
import { Card, Notice } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { ApiError, del, errorMessage, patch, post } from '@/lib/api';
import { keys, refreshRelations, storeProfile, useMe } from '@/lib/queries';
import { queryClient } from '@/lib/query-client';
import { issueMessage, say, useI18n } from '@/lib/i18n';
import { options, useLabels } from './options';

/** Sharing and removing one contact; once the candidate has joined, only they decide what is shared. */
function useContactActions(profile: ProfileView) {
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.profile(profile.id) });
  const share = useMutation({
    mutationFn: (contact: ContactView) =>
      patch<ContactView>(`/profiles/${profile.id}/contacts/${contact.id}`, { shareWithConnections: !contact.shareWithConnections }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  const remove = useMutation({
    mutationFn: (contact: ContactView) => del(`/profiles/${profile.id}/contacts/${contact.id}`),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  return { share, remove, sharingIsTheCandidates: profile.candidate.joined && profile.me.role !== 'candidate' };
}

function ContactRow({ profile, contact, actions }: { profile: ProfileView; contact: ContactView; actions: ReturnType<typeof useContactActions> }) {
  const { t } = useI18n();
  const { contactKindLabels, platformLabels } = useLabels();
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-muted-foreground uppercase">
          {contact.kind === 'social' && contact.platform ? platformLabels[contact.platform] : contactKindLabels[contact.kind]}
        </p>
        <p className="break-all">{contact.value}</p>
        {contact.kind !== 'social' && (
          <p className="text-xs text-muted-foreground">
            {t(contact.verified ? 'contacts.verified' : contact.notVerifiedByCandidate ? 'contacts.notVerifiedByCandidate' : 'contacts.notVerified')}
          </p>
        )}
      </div>
      <div className="flex items-center gap-3">
        {contact.kind !== 'social' && (
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={contact.shareWithConnections}
              disabled={actions.sharingIsTheCandidates || actions.share.isPending}
              onCheckedChange={() => actions.share.mutate(contact)}
              aria-label={t('contacts.shareWith', { value: contact.value })}
            />
            {t('contacts.share')}
          </label>
        )}
        {profile.me.canEdit && (
          <Button variant="ghost" size="icon" aria-label={t('contacts.remove', { value: contact.value })} disabled={actions.remove.isPending} onClick={() => actions.remove.mutate(contact)}>
            <Trash2 />
          </Button>
        )}
      </div>
    </li>
  );
}

/** Where the panels sit: their own card in the wizard (h2), or inside the profile page's section (h4, no frame). */
type PanelPlace = { titleAs?: 'h2' | 'h4'; bare?: boolean };

function PanelFrame({ bare, children }: { bare?: boolean; children: ReactNode }) {
  return bare ? <div className="m-contact-panel">{children}</div> : <Card>{children}</Card>;
}

export function ContactsPanel({ profile, children, titleAs: Title = 'h2', bare }: { profile: ProfileView; children?: ReactNode } & PanelPlace) {
  const managed = profile.management === 'manager';
  const actions = useContactActions(profile);
  const { sharingIsTheCandidates } = actions;
  const { t } = useI18n();
  // Phone and email here; social accounts have their own section (owner, 20 Nov 2026).
  const direct = profile.contacts.filter((contact) => contact.kind !== 'social');

  const groups = managed
    ? ([
        ['candidate', t('contacts.candidate')],
        ['manager', t('contacts.manager')],
      ] as const)
    : ([['candidate', t('contacts.contacts')]] as const);

  const hasAny = direct.length > 0;
  return (
    // One card for everything about reaching this person (owner, 6 Nov 2026): what is saved, adding more, and
    // (passed in as children) verifying the account holder's phone.
    <PanelFrame bare={bare}>
      <Title className="font-serif text-2xl">{t('contacts.title')}</Title>
      <p className="mt-2 text-sm text-muted-foreground">
        {t('contacts.notice')} {sharingIsTheCandidates && t('contacts.candidateDecides')}
      </p>
      {groups.map(([person, title]) => {
        const contacts = direct.filter((contact) => contact.person === person);
        return (
          <section key={person} className="mt-5" aria-label={title}>
            {managed && <h3 className="text-sm font-semibold">{title}</h3>}
            {contacts.length === 0 ? (
              managed && <p className="mt-1 text-sm text-muted-foreground">{t('contacts.none')}</p>
            ) : (
              <ul className="mt-1 divide-y rounded-[12px] border px-4">
                {contacts.map((contact) => (
                  <ContactRow key={contact.id} profile={profile} contact={contact} actions={actions} />
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {!managed && !hasAny && <p className="mt-4 text-sm text-muted-foreground">{t('contacts.none')}</p>}
      {profile.me.canEdit && <UseVerifiedPhone profile={profile} />}
      {profile.me.canEdit && <AddContact profile={profile} startOpen={!hasAny} />}
      {children}
    </PanelFrame>
  );
}

/**
 * Publishing needs a phone among the contacts, which is not the same as the account's verified phone. When the profile
 * has no phone yet, offer that verified number in one tap, so nobody types it again or wonders why it is "still needed".
 */
function UseVerifiedPhone({ profile }: { profile: ProfileView }) {
  const me = useMe().data;
  const { t } = useI18n();
  const add = useMutation({
    mutationFn: () =>
      post<ContactView>(`/profiles/${profile.id}/contacts`, { person: profile.me.role === 'manager' ? 'manager' : 'candidate', kind: 'phone', value: me!.phoneNumber }),
    onSuccess: async () => {
      toast.success(say('contacts.added'));
      await queryClient.invalidateQueries({ queryKey: keys.profile(profile.id) });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  if (!me?.phoneNumberVerified || !me.phoneNumber || profile.contacts.some((contact) => contact.kind === 'phone')) return null;
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[var(--ui-accent)] bg-[color-mix(in_srgb,var(--ui-accent)_12%,var(--ui-surface))] px-4 py-3 text-sm">
      <p className="min-w-0 flex-1 basis-60">{t('contacts.useVerified.body', { phone: me.phoneNumber })}</p>
      <Button className="h-11" disabled={add.isPending} onClick={() => add.mutate()}>
        {t('contacts.useVerified.button')}
      </Button>
    </div>
  );
}

function AddContact({ profile, startOpen }: { profile: ProfileView; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [person, setPerson] = useState<ContactInput['person']>(profile.me.role === 'manager' ? 'manager' : 'candidate');
  const [kind, setKind] = useState<'phone' | 'email'>('phone');
  const [value, setValue] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { t } = useI18n();
  const { contactKindLabels } = useLabels();
  const add = useMutation({
    mutationFn: (input: ContactInput) => post<ContactView>(`/profiles/${profile.id}/contacts`, input),
    onSuccess: async () => {
      setValue('');
      setErrors({});
      setOpen(false);
      toast.success(say('contacts.added'));
      await queryClient.invalidateQueries({ queryKey: keys.profile(profile.id) });
    },
    onError: (error) => setErrors(error instanceof ApiError ? { ...error.fields, _: error.code === 'VALIDATION' ? '' : error.message } : { _: errorMessage(error) }),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    const input = { person, kind, value };
    const checked = contactSchema.safeParse(input);
    if (!checked.success) {
      setErrors(
        Object.fromEntries(
          checked.error.issues.map((issue) => [issue.path.join('.') || '_', issueMessage(issue as Parameters<typeof issueMessage>[0])]),
        ),
      );
      return;
    }
    add.mutate(input);
  }
  if (!open) {
    return (
      <Button variant="outline" className="mt-4 h-11" onClick={() => setOpen(true)}>
        <Plus aria-hidden="true" />
        {t('contacts.add.title')}
      </Button>
    );
  }
  return (
    <section aria-labelledby="add-contact" className="mt-6 border-t pt-5">
      <h3 id="add-contact" className="font-semibold">{t('contacts.add.title')}</h3>
      <form onSubmit={submit} className="mt-4 grid gap-5 sm:grid-cols-2">
        {errors._ && (
          <div className="sm:col-span-2">
            <Notice tone="error">{errors._}</Notice>
          </div>
        )}
        {profile.management === 'manager' && (
          <SelectField
            label={t('contacts.add.whose')}
            value={person}
            onChange={(next) => next && setPerson(next)}
            options={[
              { value: 'candidate', label: t('contacts.add.candidates') },
              { value: 'manager', label: t('contacts.add.mine') },
            ]}
          />
        )}
        <SelectField
          label={t('contacts.add.type')}
          value={kind}
          onChange={(next) => {
            if (!next) return;
            setKind(next);
            setValue('');
          }}
          options={(['phone', 'email'] as const).map((value) => ({ value, label: contactKindLabels[value] }))}
        />
        {kind === 'phone' ? (
          <PhoneField
            className="sm:col-span-2"
            label={t('contacts.add.phone')}
            value={value}
            onChange={setValue}
            error={errors.value}
            hint={person === 'candidate' && profile.me.role === 'manager' ? t('contacts.add.phoneHint') : undefined}
          />
        ) : (
          <TextField
            className="sm:col-span-2"
            label={t('contacts.add.email')}
            type="email"
            value={value}
            onChange={setValue}
            error={errors.value}
          />
        )}
        <div className="flex flex-wrap gap-3 sm:col-span-2">
          <Button type="submit" className="h-11" disabled={add.isPending || !value.trim()}>
            {add.isPending ? t('contacts.add.adding') : t('contacts.add.submit')}
          </Button>
          {profile.contacts.length > 0 && (
            <Button type="button" variant="ghost" className="h-11" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}

/**
 * "Show my social media links to mutual connections" (owner, 25 Dec 2026): one switch for every mutual connection, now
 * and later, off at first. The candidate's once they have joined, otherwise the manager's. "Change on your profile", beside
 * what a connection sees, opens the profile at this switch (#social-links).
 */
function SocialLinksSwitch({ profile, disabled }: { profile: ProfileView; disabled: boolean }) {
  const { t } = useI18n();
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === '#social-links') document.getElementById('social-links')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [hash]);
  const change = useMutation({
    mutationFn: (showSocialLinks: boolean) => patch<ProfileView>(`/profiles/${profile.id}/social-links`, { showSocialLinks }),
    onSuccess: async (updated) => {
      await storeProfile(updated);
      toast.success(say(updated.showSocialLinks ? 'contacts.social.switch.turnedOn' : 'contacts.social.switch.turnedOff'));
      await refreshRelations();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <div className="m-toggle mt-4" id="social-links">
      <div>
        <strong>{t('contacts.social.switch')}</strong>
        <p>{t(profile.showSocialLinks ? 'contacts.social.switch.on' : 'contacts.social.switch.off')}</p>
        {disabled && <p>{t('contacts.social.switch.candidate')}</p>}
      </div>
      <Switch
        checked={profile.showSocialLinks}
        disabled={disabled || change.isPending}
        onCheckedChange={(checked) => change.mutate(checked)}
        aria-label={t('contacts.social.switch')}
      />
    </div>
  );
}

/**
 * Social handles (owner, 20 Nov 2026): the candidate's accounts on Facebook, Instagram, X, a website and the like, as a
 * username or a link, below the contact details. Private like every contact, with one switch for all of them.
 */
export function SocialHandles({ profile, titleAs: Title = 'h2', bare }: { profile: ProfileView } & PanelPlace) {
  const { t } = useI18n();
  const { platformLabels } = useLabels();
  const actions = useContactActions(profile);
  const socials = profile.contacts.filter((contact) => contact.kind === 'social');
  const [platform, setPlatform] = useState<NonNullable<ContactInput['platform']> | ''>('');
  const [value, setValue] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const full = socials.length >= MAX_SOCIAL_LINKS;
  const add = useMutation({
    mutationFn: (input: ContactInput) => post<ContactView>(`/profiles/${profile.id}/contacts`, input),
    onSuccess: async () => {
      setValue('');
      setPlatform('');
      setErrors({});
      toast.success(say('contacts.added'));
      await queryClient.invalidateQueries({ queryKey: keys.profile(profile.id) });
    },
    onError: (error) => setErrors(error instanceof ApiError ? { ...error.fields, _: error.code === 'VALIDATION' ? '' : error.message } : { _: errorMessage(error) }),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!platform) return setErrors({ platform: say('validation.chooseOption') });
    const input: ContactInput = { person: 'candidate', kind: 'social', platform, value };
    const checked = contactSchema.safeParse(input);
    if (!checked.success) {
      setErrors(Object.fromEntries(checked.error.issues.map((issue) => [issue.path.join('.') || '_', issueMessage(issue as Parameters<typeof issueMessage>[0])])));
      return;
    }
    add.mutate(input);
  }
  return (
    <PanelFrame bare={bare}>
      <Title className="font-serif text-2xl">{t('contacts.social.title')}</Title>
      <p className="mt-2 text-sm text-muted-foreground">{t('contacts.social.intro', { max: MAX_SOCIAL_LINKS })}</p>
      <SocialLinksSwitch profile={profile} disabled={actions.sharingIsTheCandidates} />
      {socials.length > 0 ? (
        <ul className="mt-4 divide-y rounded-[12px] border px-4" aria-label={t('contacts.social.title')}>
          {socials.map((contact) => (
            <ContactRow key={contact.id} profile={profile} contact={contact} actions={actions} />
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">{t('contacts.social.none')}</p>
      )}
      {profile.me.canEdit && !full && (
        <form onSubmit={submit} className="mt-5 grid gap-5 border-t pt-5 sm:grid-cols-2">
          {errors._ && (
            <div className="sm:col-span-2">
              <Notice tone="error">{errors._}</Notice>
            </div>
          )}
          <SelectField label={t('contacts.add.platform')} value={platform} onChange={setPlatform} options={options(platformLabels)} error={errors.platform} />
          <TextField label={t('contacts.social.value')} hint={t('contacts.social.valueHint')} maxLength={300} value={value} onChange={setValue} error={errors.value} />
          <div className="sm:col-span-2">
            <Button type="submit" variant="outline" className="h-11" disabled={add.isPending || !value.trim()}>
              <Plus aria-hidden="true" />
              {add.isPending ? t('contacts.add.adding') : t('contacts.social.add')}
            </Button>
          </div>
        </form>
      )}
      {full && <p className="mt-4 text-sm text-muted-foreground">{t('contacts.social.full', { max: MAX_SOCIAL_LINKS })}</p>}
    </PanelFrame>
  );
}
