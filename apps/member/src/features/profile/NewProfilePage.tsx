/**
 * Step 1 of the setup wizard, "Your role" (SCREEN-028, decision B3): who the profile is for, as the demo's role cards
 * (.m-role-grid, .m-role-option). Myself makes a self-managed profile; every other card a managed one with that
 * relationship, and then asks the manager's own name and, optionally, the candidate's email (owner, 20 Nov 2026: the
 * candidate is invited there when the manager finishes step 5). After the matching declaration, Continue creates the
 * profile (POST /profiles) and opens The essentials at /profiles/:id/essentials.
 *
 * One profile per account (owner, 20 Nov 2026): an account that already has one is taken to it.
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, UserRound, Users } from 'lucide-react';
import { Navigate, useNavigate } from 'react-router';
import { MANAGER_RELATIONSHIPS, type ContactView, type ProfileView } from '@fh/shared';
import { CheckboxField, TextField } from '@/components/form/fields';
import { AppShell, Loading, Notice } from '@/components/layout';
import { ApiError, del, errorMessage, post } from '@/lib/api';
import { authClient } from '@/lib/auth-client';
import { keys, storeProfile, useMe, useProfiles } from '@/lib/queries';
import { queryClient } from '@/lib/query-client';
import { useI18n } from '@/lib/i18n';
import { Onboarding } from './Onboarding';

type Role = 'self' | (typeof MANAGER_RELATIONSHIPS)[number];
const ROLES: Role[] = ['self', ...MANAGER_RELATIONSHIPS];

export default function NewProfilePage() {
  const profiles = useProfiles();
  const live = (profiles.data ?? []).filter((profile) => profile.status !== 'deleted');
  if (profiles.isPending)
    return (
      <AppShell onboarding>
        <main id="main" className="m-main">
          <Loading />
        </main>
      </AppShell>
    );
  if (live[0]) return <Navigate to={`/profiles/${live[0].id}`} replace />;
  return (
    <AppShell onboarding>
      <RoleStep />
    </AppShell>
  );
}

/** The account holder's name as a manager types it; saved on the account (invitations and "managed by" use it). */
async function saveName(name: string) {
  const result = await authClient.updateUser({ name });
  if (result.error) throw new Error(result.error.message ?? '');
  await queryClient.invalidateQueries({ queryKey: keys.me });
}

function RoleStep() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const me = useMe().data;
  const [role, setRole] = useState<Role | ''>('');
  const [declared, setDeclared] = useState(false);
  const [name, setName] = useState(me?.name ?? '');
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const self = role === 'self';
  const create = useMutation({
    mutationFn: async () => {
      if (!self && name.trim() !== (me?.name ?? '')) await saveName(name.trim());
      return post<ProfileView>(
        '/profiles',
        self
          ? { management: 'self', adultDeclared: true }
          : { management: 'manager', relationship: role, authorityDeclared: true, ...(email.trim() && { candidateEmail: email.trim() }) },
      );
    },
    onSuccess: async (profile) => {
      await storeProfile(profile);
      navigate(`/profiles/${profile.id}/essentials`);
    },
    onError: (err) => {
      if (err instanceof ApiError && Object.keys(err.fields).length) setErrors(err.fields);
      setError(errorMessage(err));
    },
  });
  return (
    <Onboarding
      step="role"
      isOpen={() => false}
      onStep={() => undefined}
      kicker={t('onboard.role.kicker')}
      title={t('create.who.title')}
      lead={t('create.who.body')}
      error={error}
      back={() => navigate('/')}
      busy={create.isPending}
      next={() => {
        if (role === '') return setError(t('onboard.role.choose'));
        if (!self && name.trim().length < 2) {
          setErrors({ name: t('create.managerName.required') });
          return setError(null);
        }
        if (!declared) return setError(t('onboard.role.declare'));
        setErrors({});
        setError(null);
        create.mutate();
      }}
    >
      <RoleCards role={role} onChoose={(option) => {
        setRole(option);
        setDeclared(false);
        setError(null);
      }} />
      {role !== '' && !self && (
        <div className="m-form-block">
          <div className="m-form-grid">
            <TextField label={t('create.managerName')} autoComplete="name" maxLength={60} value={name} onChange={setName} error={errors.name} />
            <TextField
              label={t('create.candidateEmail')}
              optional
              type="email"
              inputMode="email"
              autoComplete="off"
              maxLength={150}
              hint={t('create.candidateEmail.hint')}
              value={email}
              onChange={setEmail}
              error={errors.candidateEmail}
            />
          </div>
        </div>
      )}
      {role !== '' && (
        <div className="m-form-block">
          <Notice>{t(self ? 'create.self.body' : 'create.manager.body')}</Notice>
          <CheckboxField checked={declared} onChange={setDeclared} label={t(self ? 'create.self.declare' : 'create.manager.declare')} />
        </div>
      )}
    </Onboarding>
  );
}

/** The demo's role cards. With `locked`, only the chosen one shows, as a reminder (the role is fixed once created). */
function RoleCards({ role, onChoose, locked = false }: { role: Role | ''; onChoose?: (role: Role) => void; locked?: boolean }) {
  const { t } = useI18n();
  const shown = locked ? ROLES.filter((option) => option === role) : ROLES;
  return (
    <div className="m-role-grid" role="group" aria-label={t('create.who.label')}>
      {shown.map((option) => {
        const chosen = role === option;
        return (
          <button
            key={option}
            type="button"
            className={`m-role-option ${chosen ? 'selected' : ''}`}
            aria-pressed={chosen}
            disabled={locked}
            onClick={() => onChoose?.(option)}
          >
            <span>
              {option === 'self' ? <UserRound size={21} aria-hidden="true" /> : <Users size={21} aria-hidden="true" />}
              <i aria-hidden="true">{chosen && <Check size={14} />}</i>
            </span>
            <strong>{t(`create.role.${option}`)}</strong>
            <small>{t(`create.role.${option}.hint`)}</small>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Step 1 once the profile exists (/profiles/:id/role): the role is shown, fixed; a manager can still correct their own
 * name and the candidate's email. `saves` gives the wizard's Continue a way to save them first.
 */
export function RoleSummary({ profile, saves }: { profile: ProfileView; saves: { current: ((after: () => void) => void) | null } }) {
  const { t } = useI18n();
  const me = useMe().data;
  const manager = profile.management === 'manager' && profile.me.role === 'manager';
  const savedEmail = profile.contacts.find((contact) => contact.person === 'candidate' && contact.kind === 'email');
  const [name, setName] = useState(me?.name ?? '');
  const [email, setEmail] = useState(savedEmail?.value ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const role: Role = profile.management === 'self' ? 'self' : (profile.manager?.relationship ?? 'family_member');
  const save = useMutation({
    mutationFn: async () => {
      if (name.trim() !== (me?.name ?? '')) await saveName(name.trim());
      const wanted = email.trim().toLowerCase();
      if (wanted !== (savedEmail?.value ?? '')) {
        if (savedEmail) await del(`/profiles/${profile.id}/contacts/${savedEmail.id}`);
        if (wanted) await post<ContactView>(`/profiles/${profile.id}/contacts`, { person: 'candidate', kind: 'email', value: wanted, shareWithConnections: false });
        await queryClient.invalidateQueries({ queryKey: keys.profile(profile.id) });
      }
    },
    onError: (err) => setErrors(err instanceof ApiError && Object.keys(err.fields).length ? { candidateEmail: err.fields.value ?? errorMessage(err) } : { name: errorMessage(err) }),
  });
  saves.current = (after) => {
    if (!manager) return after();
    if (name.trim().length < 2) return setErrors({ name: t('create.managerName.required') });
    setErrors({});
    save.mutate(undefined, { onSuccess: () => after() });
  };
  return (
    <>
      <RoleCards role={role} locked />
      {manager && (
        <div className="m-form-block">
          <div className="m-form-grid">
            <TextField label={t('create.managerName')} autoComplete="name" maxLength={60} value={name} onChange={setName} error={errors.name} />
            <TextField
              label={t('create.candidateEmail')}
              optional
              type="email"
              inputMode="email"
              autoComplete="off"
              maxLength={150}
              hint={t('create.candidateEmail.hint')}
              value={email}
              onChange={setEmail}
              error={errors.candidateEmail}
              disabled={profile.candidate.joined}
            />
          </div>
        </div>
      )}
      <Notice>{t('onboard.role.fixed')}</Notice>
    </>
  );
}
