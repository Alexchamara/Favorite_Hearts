/**
 * Contact details and social handles after a match (owner, 2 Dec 2026). Since D-R1 (7 Dec 2026) contact details are
 * granted both ways on acceptance and can be withdrawn and asked for again; social handles keep their own ask and
 * grant. `ShareCards` shows
 * the other side's two cards on their profile (ask, waiting, shared, declined); `MySharing` lets the profile's
 * candidate (or, before the candidate joins, its manager) share, decline or withdraw its own, one at a time.
 */
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Clock, LockKeyhole } from 'lucide-react';
import { toast } from 'sonner';
import type { ConnectionShares, ContactsHidden, ShareCategory, ShareState, SharedContact } from '@fh/shared';
import { Confirm } from '@/components/confirm';
import { Button } from '@/components/ui/button';
import { errorMessage, post } from '@/lib/api';
import { say, useI18n } from '@/lib/i18n';
import { refreshRelations } from '@/lib/queries';
import { ContactList } from './MemberCard';

const CATEGORIES: ShareCategory[] = ['contact', 'social'];

const inCategory = (contacts: SharedContact[], category: ShareCategory) =>
  contacts.filter((contact) => (category === 'social') === (contact.kind === 'social'));

function useShareAction(connectionId: string | null) {
  return useMutation({
    mutationFn: ({ category, action }: { category: ShareCategory; action: 'request' | 'grant' | 'decline' | 'withdraw' }) =>
      post<ConnectionShares>(`/connections/${connectionId}/shares`, { category, action }),
    onSuccess: async (_shares, { action }) => {
      toast.success(say(`shares.done.${action}`));
      await refreshRelations();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

/** The other side's contact details and social handles, as two cards. */
export function ShareCards({
  shares,
  contacts,
  contactsHidden,
  name,
}: {
  shares: ConnectionShares | null;
  contacts: SharedContact[] | null;
  contactsHidden: ContactsHidden | null;
  name: string;
}) {
  const { t } = useI18n();
  const act = useShareAction(shares?.connectionId ?? null);
  return (
    <div className="m-share-cards">
      {CATEGORIES.map((category) => {
        const state: ShareState = shares?.theirs[category] ?? 'none';
        const shown = contacts && state === 'granted' ? inCategory(contacts, category) : null;
        return (
          <section key={category} className="m-private-box m-contact-card" aria-labelledby={`share-${category}`}>
            {shown ? <CheckCircle2 size={21} aria-hidden="true" /> : state === 'requested' ? <Clock size={21} aria-hidden="true" /> : <LockKeyhole size={21} aria-hidden="true" />}
            <div>
              {/* No icon before the heading (owner's review notes, 7 Dec 2026). */}
              <h3 id={`share-${category}`}>{t(`shares.title.${category}`)}</h3>
              {!shares ? (
                <p>
                  {t(
                    contactsHidden === 'plan_needed'
                      ? 'memberPage.contacts.plan'
                      : category === 'contact'
                        ? 'memberPage.contacts.afterAccept'
                        : 'memberPage.contacts.afterAccept.social',
                  )}
                </p>
              ) : !contacts ? (
                <p>{t(contactsHidden === 'plan_needed' ? 'memberPage.contacts.plan' : 'connections.hidden.candidate')}</p>
              ) : shown ? (
                shown.length ? <ContactList contacts={shown} /> : <p>{t('shares.emptyGranted', { name })}</p>
              ) : state === 'requested' ? (
                <p>{t('shares.waiting', { name })}</p>
              ) : (
                <>
                  <p>{t(state === 'declined' ? 'shares.declined' : `shares.ask.body.${category}`, { name })}</p>
                  {shares.canAsk && state !== 'declined' && (
                    <Button variant="outline" className="mt-3 h-11" disabled={act.isPending} onClick={() => act.mutate({ category, action: 'request' })}>
                      {t(`shares.ask.${category}`)}
                    </Button>
                  )}
                </>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** What the acting profile shares with one connection, and the buttons to share, decline or withdraw. */
export function MySharing({ shares, name }: { shares: ConnectionShares; name: string }) {
  const { t } = useI18n();
  const act = useShareAction(shares.connectionId);
  return (
    <div className="m-my-sharing">
      <h4>{t('shares.mine.title')}</h4>
      {!shares.canGrant && <p className="text-sm text-muted-foreground">{t('shares.mine.candidateDecides')}</p>}
      <ul>
        {CATEGORIES.map((category) => {
          const state = shares.mine[category];
          return (
            <li key={category}>
              <span>
                <strong>{t(`shares.title.${category}`)}</strong>
                <small>{t(`shares.mine.state.${state}`, { name })}</small>
              </span>
              {shares.canGrant && (
                <span className="m-my-sharing-actions">
                  {state === 'granted' ? (
                    <Confirm
                      title={t(`shares.withdraw.title.${category}`, { name })}
                      action={t('shares.withdraw')}
                      destructive
                      onConfirm={() => act.mutate({ category, action: 'withdraw' })}
                      trigger={
                        <Button variant="outline" className="h-11" disabled={act.isPending}>
                          {t('shares.withdraw')}
                        </Button>
                      }
                    >
                      <p>{t('shares.withdraw.body', { name })}</p>
                    </Confirm>
                  ) : (
                    <>
                      <Button className="h-11" disabled={act.isPending} onClick={() => act.mutate({ category, action: 'grant' })}>
                        {t('shares.grant')}
                      </Button>
                      {state === 'requested' && (
                        <Button variant="outline" className="h-11" disabled={act.isPending} onClick={() => act.mutate({ category, action: 'decline' })}>
                          {t('shares.decline')}
                        </Button>
                      )}
                    </>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
