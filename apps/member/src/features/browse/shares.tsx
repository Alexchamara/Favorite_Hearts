/**
 * What two connected profiles share. Contact details (D-R1, 7 Dec 2026) are granted both ways on acceptance and can be
 * withdrawn and asked for again, one connection at a time. Social handles (pricing v1.1, 25 Dec 2026) follow one switch on
 * each profile, "Show my social media links to mutual connections": nobody asks for them. `ShareCards` shows the other
 * side's two cards on their profile; `MySharing` what the acting profile shares, which its candidate (or, before the
 * candidate joins, its manager) decides.
 */
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Clock, LockKeyhole } from 'lucide-react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import type { ConnectionShares, ContactsHidden, SharedContact } from '@fh/shared';
import { Confirm } from '@/components/confirm';
import { Button } from '@/components/ui/button';
import { errorMessage, post } from '@/lib/api';
import { say, useI18n } from '@/lib/i18n';
import { refreshRelations } from '@/lib/queries';
import { ContactList } from './MemberCard';

function useShareAction(connectionId: string | null) {
  return useMutation({
    mutationFn: (action: 'request' | 'grant' | 'decline' | 'withdraw') =>
      post<ConnectionShares>(`/connections/${connectionId}/shares`, { category: 'contact', action }),
    onSuccess: async (_shares, action) => {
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
  const state = shares?.theirs ?? 'none';
  const direct = contacts && state === 'granted' ? contacts.filter((contact) => contact.kind !== 'social') : null;
  const social = contacts?.filter((contact) => contact.kind === 'social') ?? [];
  const hidden = t(contactsHidden === 'plan_needed' ? 'memberPage.contacts.plan' : 'connections.hidden.candidate');
  return (
    <div className="m-share-cards">
      <section className="m-private-box m-contact-card" aria-labelledby="share-contact">
        {direct ? <CheckCircle2 size={21} aria-hidden="true" /> : state === 'requested' ? <Clock size={21} aria-hidden="true" /> : <LockKeyhole size={21} aria-hidden="true" />}
        <div>
          {/* No icon before the heading (owner's review notes, 7 Dec 2026). */}
          <h3 id="share-contact">{t('shares.title.contact')}</h3>
          {!shares ? (
            <p>{contactsHidden === 'plan_needed' ? hidden : t('memberPage.contacts.afterAccept')}</p>
          ) : !contacts ? (
            <p>{hidden}</p>
          ) : direct ? (
            direct.length ? <ContactList contacts={direct} /> : <p>{t('shares.emptyGranted', { name })}</p>
          ) : state === 'requested' ? (
            <p>{t('shares.waiting', { name })}</p>
          ) : (
            <>
              <p>{t(state === 'declined' ? 'shares.declined' : 'shares.ask.body.contact', { name })}</p>
              {shares.canAsk && state !== 'declined' && (
                <Button variant="outline" className="mt-3 h-11" disabled={act.isPending} onClick={() => act.mutate('request')}>
                  {t('shares.ask.contact')}
                </Button>
              )}
            </>
          )}
        </div>
      </section>
      <section className="m-private-box m-contact-card" aria-labelledby="share-social">
        {social.length ? <CheckCircle2 size={21} aria-hidden="true" /> : <LockKeyhole size={21} aria-hidden="true" />}
        <div>
          <h3 id="share-social">{t('shares.title.social')}</h3>
          {!shares ? (
            <p>{contactsHidden === 'plan_needed' ? hidden : t('memberPage.contacts.afterAccept.social')}</p>
          ) : !contacts ? (
            <p>{hidden}</p>
          ) : social.length ? (
            <ContactList contacts={social} />
          ) : (
            <p>{t('shares.social.none', { name })}</p>
          )}
        </div>
      </section>
    </div>
  );
}

/**
 * What the acting profile shares with one connection: contact details, with the buttons to share, decline or withdraw,
 * and whether its social handles are shown, which is set once for all connections on the profile (`profileId`).
 */
export function MySharing({ shares, name, profileId }: { shares: ConnectionShares; name: string; profileId: string }) {
  const { t } = useI18n();
  const act = useShareAction(shares.connectionId);
  const state = shares.mine;
  return (
    <div className="m-my-sharing">
      <h4>{t('shares.mine.title')}</h4>
      {!shares.canGrant && <p className="text-sm text-muted-foreground">{t('shares.mine.candidateDecides')}</p>}
      <ul>
        <li>
          <span>
            <strong>{t('shares.title.contact')}</strong>
            <small>{t(`shares.mine.state.${state}`, { name })}</small>
          </span>
          {shares.canGrant && (
            <span className="m-my-sharing-actions">
              {state === 'granted' ? (
                <Confirm
                  title={t('shares.withdraw.title.contact', { name })}
                  action={t('shares.withdraw')}
                  destructive
                  onConfirm={() => act.mutate('withdraw')}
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
                  <Button className="h-11" disabled={act.isPending} onClick={() => act.mutate('grant')}>
                    {t('shares.grant')}
                  </Button>
                  {state === 'requested' && (
                    <Button variant="outline" className="h-11" disabled={act.isPending} onClick={() => act.mutate('decline')}>
                      {t('shares.decline')}
                    </Button>
                  )}
                </>
              )}
            </span>
          )}
        </li>
        <li>
          <span>
            <strong>{t('shares.title.social')}</strong>
            <small>{t(shares.mySocialLinks ? 'shares.mine.social.on' : 'shares.mine.social.off')}</small>
          </span>
          {shares.canGrant && (
            <Link className="m-text" to={`/profiles/${profileId}/publish#social-links`}>
              {t('shares.mine.social.change')}
            </Link>
          )}
        </li>
      </ul>
    </div>
  );
}
