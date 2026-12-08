/**
 * Contact us (SCREEN-048), the demo's support page: one card per channel (.m-support-grid of .m-surface). The channels
 * are the website's own (apps/website/site.config.json; owner, 30 Oct 2026; audit X06): WhatsApp and calls on one
 * number, and email, each card showing the number or address (owner's review notes, 7 Dec 2026). Facebook, YouTube
 * and TikTok follow Email with their logos, always: "Coming soon" until their address is set there (D-R3). Help and
 * the policies are no longer listed here (owner's review notes, 7 Dec 2026).
 */
import { ArrowUpRight, Mail, Phone } from 'lucide-react';
import type { ReactNode } from 'react';
import { BrandIcon, type BrandName } from '@/components/brand-icons';
import { AppShell, phoneDigits, phoneLabel } from '@/components/layout';
import { useI18n, type AppTextKey } from '@/lib/i18n';
import site from '../../../../website/site.config.json';

type Channel = { key: string; name: string; description: AppTextKey; icon: ReactNode; href: string | null; value?: string };

/** Always shown, in this order (D-R3); any other platform in the config shows once its address is set. */
const SOCIAL: [string, BrandName][] = [
  ['Facebook', 'facebook'],
  ['YouTube', 'youtube'],
  ['TikTok', 'tiktok'],
  ['Instagram', 'instagram'],
];
const ALWAYS = new Set(['Facebook', 'YouTube', 'TikTok']);

export default function ContactPage() {
  const { t } = useI18n();
  const social = site.social as Record<string, string | null>;
  const channels: Channel[] = [
    { key: 'whatsapp', name: 'WhatsApp', description: 'contact.whatsapp.desc', icon: <BrandIcon name="whatsapp" size={25} />, href: `https://wa.me/${phoneDigits}`, value: phoneLabel },
    { key: 'call', name: t('contact.call.name'), description: 'contact.call.desc', icon: <Phone size={25} aria-hidden="true" />, href: `tel:${site.telephone}`, value: phoneLabel },
    { key: 'email', name: t('contact.email.name'), description: 'contact.email.desc', icon: <Mail size={25} aria-hidden="true" />, href: `mailto:${site.email}`, value: site.email },
    ...SOCIAL.filter(([name]) => ALWAYS.has(name) || social[name]).map(([name, brand]) => ({
      key: brand,
      name,
      description: 'contact.social.desc' as const,
      icon: <BrandIcon name={brand} size={25} />,
      href: social[name] ?? null,
    })),
  ];
  return (
    <AppShell width="wide">
      <div className="m-page-heading">
        <div>
          <span className="m-kicker uppercase">{t('contact.kicker')}</span>
          <h1>{t('contact.title')}</h1>
          <p>{t('contact.lead')}</p>
        </div>
      </div>
      <div className="m-support-grid">
        {channels.map(({ key, name, description, icon, href, value }) => (
          <section className="m-surface" key={key} aria-labelledby={`channel-${key}`}>
            {icon}
            <h2 id={`channel-${key}`}>{name}</h2>
            <p>{t(description)}</p>
            {value && (
              <p className="m-support-value" translate="no">
                {value}
              </p>
            )}
            {href ? (
              <a className="m-btn m-secondary" href={href} {...(href.startsWith('https:') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
                {t('contact.open', { name })}
                <ArrowUpRight size={16} aria-hidden="true" />
              </a>
            ) : (
              <button type="button" className="m-btn m-secondary m-support-soon" disabled>
                {t('contact.soon')}
              </button>
            )}
          </section>
        ))}
      </div>
      <div className="m-note">
        <p>{t('layout.staffNeverAsk')}</p>
      </div>
    </AppShell>
  );
}
