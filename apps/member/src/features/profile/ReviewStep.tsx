/**
 * Step 5, Review (owner, 20 Nov 2026): the whole profile as entered, in one scrolling box to read through and check,
 * each part with a way back to its step; then the confirmation and Finish (the wizard's button). No plans or deleting
 * here: plans are in the menu once inside.
 */
import type { ReactNode } from 'react';
import { Pencil, Users } from 'lucide-react';
import { ageOn, type ProfileView } from '@fh/shared';
import { CheckboxField } from '@/components/form/fields';
import { Notice } from '@/components/layout';
import { useI18n, type Translate } from '@/lib/i18n';
import type { WizardStep } from './Onboarding';
import { BrandIcon } from '@/components/brand-icons';
import {
  contactOwnerLabel,
  contactOwners,
  countryNameIn,
  formatHeight,
  managerTag,
  suggestionLabel,
  useCountries,
  useLabels,
  type LabelSet,
} from './options';

type Fact = [label: string, value: string | null];

/** The profile's details, grouped as the steps ask for them; empty answers are left out. */
export function profileFacts(t: Translate, labels: LabelSet, countryName: (code: string) => string, profile: ProfileView) {
  const f = profile.fields;
  const pick = <K extends string>(map: Record<K, string>, value: K | null | undefined) => (value ? (map[value] ?? value) : null);
  const list = (items: string[] | null | undefined) => (items?.length ? items.join(', ') : null);
  return {
    essentials: [
      [t('details.gender'), pick(labels.genderLabels, f.gender)],
      [t('details.age'), f.birthDate ? t('details.ageOption', { age: ageOn(f.birthDate) }) : null],
      [t('details.marital'), pick(labels.maritalLabels, f.maritalStatus)],
      [t('details.country'), f.countryCode ? countryName(f.countryCode) : null],
      [t(f.countryCode === 'LK' ? 'details.district' : 'details.region'), f.region ? suggestionLabel(t, 'district', f.region) : null],
      [t('details.city'), f.city],
      [t('details.occupation'), f.occupation ? suggestionLabel(t, 'occupation', f.occupation) : null],
      [t('details.education'), f.education ? suggestionLabel(t, 'education', f.education) : null],
      [t('details.height'), f.heightCm ? formatHeight(t, Number(f.heightCm)) : null],
      [t('details.income'), pick(labels.incomeLabels, f.incomeRange)],
      [t('details.religion'), pick(labels.religionLabels, f.religion)],
      [t('details.motherTongue'), f.motherTongue ? suggestionLabel(t, 'spokenLanguage', f.motherTongue) : null],
      [t('details.languages'), list(f.languages?.map((language) => suggestionLabel(t, 'spokenLanguage', language)))],
    ] as Fact[],
    about: [
      [t('details.values'), list(f.values?.map((value) => labels.valueLabels[value]))],
      [t('details.timeline'), pick(labels.timelineLabels, f.timeline)],
      [t('details.relocation'), pick(labels.relocationLabels, f.relocation)],
      [t('details.horoscope'), pick(labels.horoscopeLabels, f.horoscopeImportance)],
    ] as Fact[],
    hobbies: (f.hobbies ?? []).map((hobby) => suggestionLabel(t, 'hobby', hobby)),
    lifestyle: [
      [t('details.diet'), pick(labels.dietLabels, f.diet)],
      [t('details.drinking'), pick(labels.habitLabels, f.drinking)],
      [t('details.smoking'), pick(labels.habitLabels, f.smoking)],
      [t('details.children'), pick(labels.childrenLabels, f.childrenPlan)],
      [t('details.involvement'), pick(labels.involvementLabels, f.familyInvolvement)],
      [t('details.community'), pick(labels.communityLabels, f.communityOpenness)],
      [t('details.caste'), f.caste?.value ? suggestionLabel(t, 'caste', f.caste.value) : null],
    ] as Fact[],
    family: [
      [t('details.motherName'), f.motherName],
      [t('details.motherOccupation'), f.motherOccupation ? suggestionLabel(t, 'occupation', f.motherOccupation) : null],
      [t('details.fatherName'), f.fatherName],
      [t('details.fatherOccupation'), f.fatherOccupation ? suggestionLabel(t, 'occupation', f.fatherOccupation) : null],
      [t('details.sisters'), list(f.sisters)],
      [t('details.brothers'), list(f.brothers)],
    ] as Fact[],
  };
}

function Facts({ facts }: { facts: Fact[] }) {
  const shown = facts.filter(([, value]) => value);
  if (!shown.length) return null;
  return (
    <dl className="m-detail-grid">
      {shown.map(([label, value]) => (
        <div key={label}>
          <dt>
            <small>{label}</small>
          </dt>
          <dd>
            <strong>{value}</strong>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A part of the preview: its heading with an icon-only edit button at the right (owner's review notes, 7 Dec 2026). */
function Part({ title, step, onEdit, children }: { title: string; step: WizardStep; onEdit: (step: WizardStep) => void; children: ReactNode }) {
  const { t } = useI18n();
  const label = t('onboard.review.edit', { part: title });
  return (
    <section className="m-profile-section" aria-label={title}>
      <div className="m-review-part-head">
        <h3>{title}</h3>
        <button type="button" className="m-review-edit" aria-label={label} title={label} onClick={() => onEdit(step)}>
          <Pencil size={16} aria-hidden="true" />
        </button>
      </div>
      {children}
    </section>
  );
}

/**
 * The letter card (owner, 2 Dec 2026): the profile as others first meet it, at the top of the preview: the first letter
 * of the name, name and age, then in small text the place, the work and who manages it, all on one left edge (owner's
 * review notes, 7 Dec 2026), on the preview's own background.
 */
function LetterCard({ profile, name, labels }: { profile: ProfileView; name: string; labels: LabelSet }) {
  const { t } = useI18n();
  const f = profile.fields;
  const initial = (f.displayName?.trim()[0] ?? '?').toLocaleUpperCase();
  const place = f.city ?? (f.region ? suggestionLabel(t, 'district', f.region) : null);
  const work = f.occupation ? suggestionLabel(t, 'occupation', f.occupation) : null;
  return (
    <div className="m-letter-card">
      <span className="m-review-avatar" aria-hidden="true">
        {initial}
      </span>
      <div className="m-letter-body">
        <span className="m-kicker uppercase">{t('onboard.review.letterKicker')}</span>
        <h2 className="m-review-name">
          {name}
          {f.birthDate ? `, ${ageOn(f.birthDate)}` : ''}
        </h2>
        {(place || work) && (
          <p className="m-letter-meta">
            {place && <span>{place}</span>}
            {work && <span>{work}</span>}
          </p>
        )}
        <span className="m-tag">
          <Users size={13} aria-hidden="true" />
          {managerTag(t, labels, profile.management, profile.manager?.relationship)}
        </span>
      </div>
    </div>
  );
}

export function ReviewStep({
  profile,
  confirmed,
  onConfirm,
  confirmError,
  onEdit,
}: {
  profile: ProfileView;
  confirmed: boolean;
  onConfirm: (value: boolean) => void;
  confirmError?: string;
  onEdit: (step: WizardStep) => void;
}) {
  const { t } = useI18n();
  const labels = useLabels();
  const countries = useCountries();
  const facts = profileFacts(t, labels, (code) => countryNameIn(countries, code), profile);
  const f = profile.fields;
  const name = f.displayName ?? t('card.untitled');
  const contacts = profile.contacts.filter((contact) => contact.kind !== 'social');
  const socials = profile.contacts.filter((contact) => contact.kind === 'social');
  const owners = contactOwners(labels, profile);
  const pending = profile.publisher?.isMe && profile.publisher.documentStatus === 'pending';
  return (
    <>
      {/* The whole profile, scrolling on its own so the confirmation stays close. Focusable, so it scrolls by keyboard. */}
      <div className="m-surface m-review-scroll" tabIndex={0} role="region" aria-label={t('onboard.review.preview', { name })}>
        <LetterCard profile={profile} name={name} labels={labels} />
        <Part title={t('details.essentials.title')} step="essentials" onEdit={onEdit}>
          <Facts facts={facts.essentials} />
        </Part>
        <Part title={t('details.about.title')} step="story" onEdit={onEdit}>
          {f.bio && <p className="whitespace-pre-line">{f.bio}</p>}
          <Facts facts={facts.about} />
        </Part>
        <Part title={t('details.beyond.title')} step="story" onEdit={onEdit}>
          {facts.hobbies.length ? (
            <div className="m-values">
              {facts.hobbies.map((hobby) => (
                <span key={hobby}>{hobby}</span>
              ))}
            </div>
          ) : (
            <p>{t('onboard.review.none')}</p>
          )}
        </Part>
        <Part title={t('details.lifestyle.title')} step="story" onEdit={onEdit}>
          <Facts facts={facts.lifestyle} />
        </Part>
        <Part title={t('details.family.title')} step="story" onEdit={onEdit}>
          <Facts facts={facts.family} />
          {f.familyStory ? <p className="whitespace-pre-line">{f.familyStory}</p> : !facts.family.some(([, v]) => v) && <p>{t('onboard.review.none')}</p>}
        </Part>
        <Part title={t('contacts.title')} step="privacy" onEdit={onEdit}>
          <p>{t('contacts.notice')}</p>
          <ul className="flex flex-col gap-1">
            {contacts.map((contact) => (
              <li key={contact.id}>
                <strong>{contactOwnerLabel(t, labels, owners, contact)}</strong>: {contact.value}
                {!contact.shareWithConnections && ` (${t('onboard.review.notShared')})`}
              </li>
            ))}
          </ul>
        </Part>
        <Part title={t('contacts.social.title')} step="privacy" onEdit={onEdit}>
          {socials.length ? (
            // Each handle with its logo instead of the platform's name (owner's review notes, 7 Dec 2026); the name and
            // whose handle it is stay for screen readers, and whose it is shows in small text.
            <ul className="m-review-socials">
              {socials.map((contact) => (
                <li key={contact.id}>
                  {contact.platform && <BrandIcon name={contact.platform} size={20} />}
                  <span className="sr-only">{contactOwnerLabel(t, labels, owners, contact)}:</span>
                  <span className="break-all">{contact.value}</span>
                  <small aria-hidden="true">{owners[contact.person]}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t('onboard.review.none')}</p>
          )}
        </Part>
      </div>
      {pending && <Notice>{t('onboard.review.pendingDocument')}</Notice>}
      <div className="m-form-block">
        <CheckboxField checked={confirmed} onChange={onConfirm} error={confirmError} label={t('onboard.review.confirm')} />
      </div>
    </>
  );
}

