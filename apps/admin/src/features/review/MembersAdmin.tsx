/**
 * Members (both roles; docs/ADMIN-PANEL-PLAN.md, phase admin-4): find a member, see their account, profiles, checks
 * and reports, and act. Contacts stay masked until revealed one by one, and every search, look and reveal is logged.
 *
 * Suspension (decision A5) stops the member and their own profiles; connections stay and plan time resumes when it is
 * lifted. A ban (decision A6, owner only) deletes the account now and bars its email and phone for 6 months.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, Search } from 'lucide-react';
import { toast } from 'sonner';
import { TextField } from '@/components/form/fields';
import { Button } from '@/components/ui/button';
import { formatWhen } from '@/lib/format';
import { ReasonAction } from '@admin/components/reason-action';
import { Card, Loading, Notice } from '@admin/components/shell';
import { errorMessage, post } from '@admin/lib/api';
import { keys, useMember, useMemberSearch, type MemberDetail } from '@admin/lib/queries';
import { queryClient } from '@admin/lib/query-client';
import { Empty } from './Empty';
import { ResidenceReview } from './Residence';

const STATUS = { active: 'Active', suspended: 'Suspended', deleted: 'Deleted' } as const;
const PROFILE_STATUS: Record<string, string> = {
  draft: 'Draft',
  published: 'Published',
  paused: 'Paused',
  engaged_or_married: 'Engaged or married',
  suspended: 'Suspended',
  deleted: 'Deleted',
};

export function MembersAdmin({ owner }: { owner: boolean }) {
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const results = useMemberSearch(query);
  if (selected) return <MemberPage userId={selected} owner={owner} onBack={() => setSelected(null)} />;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setQuery(term.trim());
  };
  return (
    <Card>
      <h3>Find a member</h3>
      <p>
        By name, email, phone number, profile name or id{owner ? ', or a payment reference' : ''}. Every search and every member you open is
        logged.
      </p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={submit} role="search">
        <div className="min-w-[240px] flex-1">
          <TextField label="Search" value={term} onChange={setTerm} autoComplete="off" />
        </div>
        <Button type="submit" className="h-11" disabled={term.trim().length < 3}>
          <Search size={16} aria-hidden="true" />
          Search
        </Button>
      </form>
      <div className="mt-4">
        {!query ? null : results.isPending ? (
          <Loading />
        ) : results.isError ? (
          <Notice tone="error">{errorMessage(results.error)}</Notice>
        ) : results.data.length === 0 ? (
          <Empty title="No member found." text="Try part of the name, or the full email or phone number." />
        ) : (
          results.data.map((hit) => (
            <div className="m-person-row" key={hit.userId}>
              <div className="m-row-copy">
                <strong>{hit.name ?? 'Unnamed account'}</strong>
                <p>
                  {[hit.email, hit.phone, STATUS[hit.status as keyof typeof STATUS] ?? hit.status, `${hit.profiles} profile${hit.profiles === 1 ? '' : 's'}`, `joined ${formatWhen(hit.createdAt)}`]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <button type="button" className="m-btn m-secondary" onClick={() => setSelected(hit.userId)}>
                Open
              </button>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}

function MemberPage({ userId, owner, onBack }: { userId: string; owner: boolean; onBack: () => void }) {
  const member = useMember(userId);
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.member(userId) });
  return (
    <div className="flex flex-col gap-6">
      <button type="button" className="m-text inline-flex min-h-11 items-center gap-2 self-start" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden="true" />
        Back to search
      </button>
      {member.isPending ? (
        <Loading />
      ) : member.isError ? (
        <Notice tone="error">{errorMessage(member.error)}</Notice>
      ) : (
        <>
          <AccountCard detail={member.data} owner={owner} refresh={refresh} onGone={onBack} />
          {member.data.account.residence && (
            <Card>
              <h3>Country of residence</h3>
              <ResidenceReview userId={userId} residence={member.data.account.residence} />
            </Card>
          )}
          <ProfilesCard detail={member.data} owner={owner} refresh={refresh} />
          <HistoryCard detail={member.data} />
        </>
      )}
    </div>
  );
}

function Reveal({ userId, field, masked }: { userId: string; field: 'email' | 'phone'; masked: string }) {
  const [value, setValue] = useState<string | null>(null);
  const reveal = useMutation({
    mutationFn: () => post<{ value: string | null }>(`/members/${encodeURIComponent(userId)}/reveal`, { field }),
    onSuccess: (result) => setValue(result.value),
  });
  return (
    <span>
      {value ?? masked}{' '}
      {!value && (
        <button type="button" className="text-sm text-brand underline underline-offset-4" disabled={reveal.isPending} onClick={() => reveal.mutate()}>
          Show (logged)
        </button>
      )}
    </span>
  );
}

function AccountCard({ detail, owner, refresh, onGone }: { detail: MemberDetail; owner: boolean; refresh: () => Promise<void>; onGone: () => void }) {
  const { account } = detail;
  const path = `/members/${encodeURIComponent(account.userId)}`;
  const suspended = account.status === 'suspended';
  return (
    <Card>
      <span className="m-kicker uppercase">Member account</span>
      <h3>{account.name ?? 'Unnamed account'}</h3>
      {suspended && (
        <Notice tone="warning" title={`Suspended ${account.suspendedAt ? formatWhen(account.suspendedAt) : ''}`}>
          {account.suspensionReason}
        </Notice>
      )}
      <dl className="mt-3 grid gap-2 text-sm">
        <Row label="Status">{STATUS[account.status]}</Row>
        <Row label="Email">
          {account.email ? <Reveal userId={account.userId} field="email" masked={account.email} /> : 'none (phone-only account)'}
          {account.email && (account.emailVerified ? ' · confirmed' : ' · not confirmed')}
        </Row>
        <Row label="Phone">
          {account.phone ? <Reveal userId={account.userId} field="phone" masked={account.phone} /> : 'none'}
          {account.phone && (account.phoneVerified ? ' · verified' : ' · not verified')}
        </Row>
        <Row label="Joined">{formatWhen(account.createdAt)}</Row>
        <Row label="Signed in">{`${account.activeSessions} session${account.activeSessions === 1 ? '' : 's'}`}</Row>
        <Row label="Their reports dismissed before">{String(account.dismissedReports)}</Row>
      </dl>
      <div className="mt-4 flex flex-wrap gap-2">
        {suspended ? (
          <ReasonAction
            label="Lift the suspension"
            title="Lift the suspension?"
            explain="The member can use the app again, their own profiles come back as they were, and plan and Boost time that stopped continues."
            run={(reason) => post<{ profiles: number }>(`${path}/unsuspend`, { reason })}
            done={async (result) => {
              toast.success(`Suspension lifted; ${result.profiles} profile${result.profiles === 1 ? '' : 's'} back.`);
              await refresh();
            }}
          />
        ) : (
          <ReasonAction
            label="Suspend"
            title={`Suspend ${account.name ?? 'this member'}?`}
            explain="They cannot use the app, and their own profiles disappear from Discover and from connections. Connections and requests stay on record and plan time stops until you lift it. The member sees that the account is suspended."
            destructive
            run={(reason) => post<{ profiles: number }>(`${path}/suspend`, { reason })}
            done={async () => {
              toast.success('Suspended.');
              await refresh();
            }}
          />
        )}
        <ReasonAction
          label="Sign out everywhere"
          title="Sign them out everywhere?"
          explain="Every member-app session ends now (for example a stolen phone). They can sign in again with their password."
          run={(reason) => post<{ ended: number }>(`${path}/sign-out`, { reason })}
          done={async (result) => {
            toast.success(`${result.ended} session${result.ended === 1 ? '' : 's'} ended.`);
            await refresh();
          }}
        />
        {owner && (
          <ReasonAction
            label="Ban"
            title={`Ban ${account.name ?? 'this member'}?`}
            explain="For serious abuse. The account is deleted now under the deletion rules: their profiles go (a profile whose candidate joined passes to the candidate), and their email and phone, kept only in scrambled form, cannot sign up again for 6 months. Payments and reports stay for the retention period. This cannot be undone."
            destructive
            confirmWord="BAN"
            run={(reason) => post(`${path}/ban`, { reason, confirm: 'BAN' })}
            done={() => {
              toast.success('Banned. The account is deleted.');
              onGone();
            }}
          />
        )}
      </div>
    </Card>
  );
}

function ProfilesCard({ detail, owner, refresh }: { detail: MemberDetail; owner: boolean; refresh: () => Promise<void> }) {
  return (
    <Card>
      <h3>Profiles</h3>
      {detail.profiles.length === 0 ? (
        <Empty title="No profiles." text="Profiles this member runs or is the candidate of appear here." />
      ) : (
        detail.profiles.map((p) => (
          <div className="m-person-row" key={p.id}>
            <div className="m-row-copy">
              <strong>{p.displayName ?? 'Untitled profile'}</strong>
              <p>
                {[
                  PROFILE_STATUS[p.status] ?? p.status,
                  p.role === 'candidate' ? (p.management === 'self' ? 'their own' : 'they are the candidate') : 'they manage it',
                  p.hidden && 'hidden by reports',
                  p.openReports > 0 && `${p.openReports} open report${p.openReports === 1 ? '' : 's'}`,
                  `${p.photos} photo${p.photos === 1 ? '' : 's'}${p.hiddenPhotos ? ` (${p.hiddenPhotos} hidden)` : ''}`,
                  owner && (p.plan ? `plan ${p.plan.planId} until ${p.plan.endsAt ? formatWhen(p.plan.endsAt) : '?'}${p.plan.renewalEndsAt ? `, then renewed until ${formatWhen(p.plan.renewalEndsAt)}` : ''}` : 'no plan'),
                  p.status === 'suspended' && p.suspensionReason && `suspended: ${p.suspensionReason}${p.suspendedWithAccount ? ' (with the account)' : ''}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {p.hidden && (
                <ReasonAction
                  label="Restore"
                  title="Show this profile again?"
                  explain="Its open reports are dismissed with your note and it shows again, unless a report about it was upheld. A Boost gets back the time it was hidden."
                  reasonLabel="Note (the reporters' reports are dismissed with it)"
                  run={(note) => post<{ dismissed: number; hidden: boolean }>(`/moderation/profiles/${p.id}/restore`, { note })}
                  done={async (result) => {
                    toast[result.hidden ? 'error' : 'success'](result.hidden ? 'Still hidden: a report about it was upheld.' : `Shown again; ${result.dismissed} report(s) dismissed.`);
                    await refresh();
                  }}
                />
              )}
              {p.status === 'suspended' && !p.suspendedWithAccount && (
                <ReasonAction
                  label="Lift the suspension"
                  title="Lift this profile's suspension?"
                  explain="It comes back as it was before, and plan and Boost time that stopped continues."
                  run={(reason) => post(`/moderation/profiles/${p.id}/unsuspend`, { reason })}
                  done={async () => {
                    toast.success('Profile back.');
                    await refresh();
                  }}
                />
              )}
              {p.status !== 'suspended' && p.status !== 'deleted' && (
                <ReasonAction
                  label="Suspend profile"
                  title={`Suspend ${p.displayName ?? 'this profile'}?`}
                  explain="Only this profile disappears; the account keeps working. Connections stay on record and plan time stops."
                  destructive
                  run={(reason) => post(`/moderation/profiles/${p.id}/suspend`, { reason })}
                  done={async () => {
                    toast.success('Profile suspended.');
                    await refresh();
                  }}
                />
              )}
              {/* Featured (owner, 2 Dec 2026): the owner shows a published profile in Discover's carousel for 7 days. */}
              {owner && p.status === 'published' && !p.hidden && <FeatureButton profileId={p.id} />}
            </div>
          </div>
        ))
      )}
    </Card>
  );
}

function FeatureButton({ profileId }: { profileId: string }) {
  const feature = useMutation({
    mutationFn: () => post(`/owner/profiles/${profileId}/feature`, {}),
    onSuccess: async () => {
      toast.success('Featured for 7 days.');
      await queryClient.invalidateQueries({ queryKey: ['owner', 'promotions'] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <Button variant="outline" className="h-11" disabled={feature.isPending} onClick={() => feature.mutate()}>
      Feature for 7 days
    </Button>
  );
}

function HistoryCard({ detail }: { detail: MemberDetail }) {
  return (
    <Card>
      <h3>History</h3>
      <h4 className="mt-3 font-semibold">Identity checks</h4>
      {detail.verification.length === 0 ? (
        <p className="text-sm">None sent.</p>
      ) : (
        <ul className="text-sm">
          {detail.verification.map((v) => (
            <li key={v.id}>
              {v.documentType} · {v.status} · sent {formatWhen(v.submittedAt)}
              {v.decisionReason ? ` · “${v.decisionReason}”` : ''}
            </li>
          ))}
        </ul>
      )}
      <h4 className="mt-3 font-semibold">Reports</h4>
      {detail.reports.length === 0 ? (
        <p className="text-sm">None made or received.</p>
      ) : (
        <ul className="text-sm">
          {detail.reports.map((r) => (
            <li key={r.id}>
              {r.made ? 'Made' : 'Received'} · {r.category} · {r.status} · {formatWhen(r.createdAt)}
            </li>
          ))}
        </ul>
      )}
      {detail.payments && (
        <>
          <h4 className="mt-3 font-semibold">Payments</h4>
          {detail.payments.length === 0 ? (
            <p className="text-sm">None.</p>
          ) : (
            <ul className="text-sm">
              {detail.payments.map((p) => (
                <li key={p.id}>
                  {p.reference} · {p.planName ?? 'plan'} · {p.status} · {formatWhen(p.createdAt)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="inline font-semibold">{label}: </dt>
      <dd className="inline">{children}</dd>
    </div>
  );
}
