/**
 * The profile editor in four steps (spec 5.2: essentials, story, family, lifestyle). Each step
 * saves on its own, sending only what changed with the version it was based on (spec A05).
 * While a new profile is being set up, each step's button is "Save and continue": it saves, then takes the member to
 * the next step, and the last one on to Photos (SetupSteps.tsx).
 */
import { useRef, useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ageOn, canonical, CASTES, EDUCATION_LEVELS, HOBBIES, OCCUPATIONS, PARENT_OCCUPATIONS, PROFILE_VALUES, profileEditSchema, SPOKEN_LANGUAGES, listKey, type ProfileFields, type ProfileView } from '@fh/shared';
import { ComboboxField } from '@/components/form/combobox';
import { CountryCombobox } from '@/components/form/country-combobox';
import { CheckboxField, ChipPicker, Field, ListField, SelectField, TextAreaField, TextField } from '@/components/form/fields';
import { TagPickerField } from '@/components/form/tag-picker';
import { Card, Notice } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { ApiError, errorMessage, patch } from '@/lib/api';
import { keys, storeProfile } from '@/lib/queries';
import { queryClient } from '@/lib/query-client';
import { issueMessage, say, useI18n } from '@/lib/i18n';
import { ageOptions, heightOptions, listOptions, options, SRI_LANKA_DISTRICTS, suggestionLabel, useCountries, useLabels } from './options';

type Key = Exclude<keyof ProfileFields, 'caste' | 'adultDeclaredAt'>;
type FormValue = string | string[];
/**
 * Where "Save and continue" goes: this step's id (to be scrolled to) and what to do after saving. In the setup wizard
 * (`register`), the parts have no buttons of their own: each registers its save, and the wizard's Continue runs them.
 */
export type Save = (after: () => void) => void;
/**
 * A wizard part: `collect` checks its fields and returns what changed (null when something is wrong, marked on its
 * fields); `fail` shows the server's field messages that belong to it. The step sends all parts in one request.
 */
type Part = { collect: () => Record<string, unknown> | null; fail: (fields: Record<string, string>) => void };
type Flow = { id: string; onContinue?: () => void; last?: boolean; register?: (part: Part) => void; heading?: boolean; intro?: boolean; bare?: boolean };

/** Saves changed fields with the newest version known (spec A05: a stale version is refused, 409). */
const saveFields = (profile: ProfileView, payload: Record<string, unknown>) =>
  patch<ProfileView>(`/profiles/${profile.id}`, { version: queryClient.getQueryData<ProfileView>(keys.profile(profile.id))?.version ?? profile.version, ...payload });
const focusFirstProblem = () =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>('.m-form-block [aria-invalid="true"], form [aria-invalid="true"]')?.focus());

/**
 * Required to go on (owner, 20 Nov 2026): the essentials (city is optional now), the bio, and the lifestyle answers,
 * which are not optional any more. The caste stays optional.
 */
const REQUIRED = new Set<Key>([
  'displayName', 'gender', 'birthDate', 'countryCode', 'occupation', 'education', 'heightCm', 'maritalStatus', 'bio',
  'diet', 'drinking', 'smoking', 'childrenPlan', 'familyInvolvement', 'communityOpenness',
]);

/**
 * The form holds the age under the birth date's key (owner, 20 Nov 2026: an age list, no birth date); it is sent as
 * `age`, and the API keeps the birth date that many years ago.
 */
const toForm = (key: Key, value: unknown): FormValue =>
  Array.isArray(value) ? value : value === null || value === undefined ? '' : key === 'birthDate' ? String(ageOn(String(value))) : String(value);
function fromForm(key: Key, value: FormValue): unknown {
  if (Array.isArray(value)) return value;
  const text = value.trim();
  if (!text) return null;
  return key === 'heightCm' || key === 'birthDate' ? Number(text) : text;
}
const same = (a: FormValue, b: FormValue) => JSON.stringify(a) === JSON.stringify(b);

function useStep(profile: ProfileView, fields: Key[]) {
  const initial = Object.fromEntries(fields.map((key) => [key, toForm(key, profile.fields[key])])) as Record<Key, FormValue>;
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: (payload: Record<string, unknown>) => saveFields(profile, payload),
    onSuccess: async (updated) => {
      toast.success(say('common.saved'));
      await storeProfile(updated);
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        setErrors(error.fields);
        if (error.code === 'VERSION_CONFLICT') void queryClient.invalidateQueries({ queryKey: keys.profile(profile.id) });
      }
    },
  });
  const set = <K extends Key>(key: K) => (value: FormValue) => {
    setValues((current) => ({ ...current, [key]: value }));
    // An answer given clears that field's message; the rest stay until the next Continue or Save.
    setErrors((current) => {
      if (!(key in current)) return current;
      const { [key]: _cleared, ...rest } = current;
      return rest;
    });
  };
  const text = (key: Key) => values[key] as string;
  const list = (key: Key) => values[key] as string[];

  /**
   * Validates the changed fields like the server will, then saves them; `after` runs once saved (or if nothing changed).
   * `complete` (the wizard's Continue): every required field of the part must be filled, changed or not, since the next
   * step opens only once they are; empty ones are marked and the first gets focus.
   */
  function collect(extra: Record<string, unknown> = {}, complete = false): Record<string, unknown> | null {
    const payload: Record<string, unknown> = { ...extra };
    const found: Record<string, string> = {};
    for (const key of fields) {
      const value = fromForm(key, values[key]);
      if (value === null && REQUIRED.has(key) && (complete || !same(values[key], initial[key]))) {
        found[key] = say('validation.required');
        continue;
      }
      if (same(values[key], initial[key])) continue;
      if (key === 'birthDate') payload.age = value;
      else payload[key] = value;
    }
    const checked = profileEditSchema.safeParse(payload);
    if (!checked.success) {
      for (const issue of checked.error.issues) {
        const path = issue.path.join('.');
        found[path === 'age' ? 'birthDate' : path] ??= issueMessage(issue as Parameters<typeof issueMessage>[0]);
      }
    }
    setErrors(found);
    if (Object.keys(found).length) {
      // Bring the first problem into view (it may be far down the step).
      focusFirstProblem();
      return null;
    }
    return payload;
  }
  function submit(extra: Record<string, unknown> = {}, after?: () => void) {
    const payload = collect(extra);
    if (!payload) return;
    if (!Object.keys(payload).length) return after ? after() : toast(say('details.nothingChanged'));
    save.mutate(payload, { onSuccess: () => after?.() });
  }
  /** The server's field messages that are this part's. */
  const fail = (all: Record<string, string>) =>
    setErrors(
      Object.fromEntries(
        Object.entries(all)
          .map(([key, message]) => [key === 'age' ? 'birthDate' : key, message] as const)
          .filter(([key]) => (fields as string[]).includes(key) || key === 'caste'),
      ),
    );
  /** The wizard's view of this part (see Part). */
  const part = (extra: Record<string, unknown> = {}): Part => ({ collect: () => collect(extra, true), fail });
  return { values, set, text, list, errors, submit, part, saving: save.isPending, failed: save.error };
}

function Step({ title, intro, children, onSave, saving, failed, canEdit, flow }: { title: string; intro?: string; children: ReactNode; onSave: () => void; saving: boolean; failed: unknown; canEdit: boolean; flow: Flow }) {
  const { t } = useI18n();
  if (flow.register) {
    // In the wizard: the demo's form block, a heading per part, its fields in .m-form-grid; the wizard saves it.
    return (
      // Named (a landmark) only with its own heading; without one the step's own section already names it.
      <section className="m-form-block" aria-labelledby={flow.heading ? flow.id : undefined}>
        {flow.heading && <h3 id={flow.id}>{title}</h3>}
        {flow.intro && intro && <p className="m-small-print">{intro}</p>}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <fieldset disabled={!canEdit || saving} className="m-form-grid">
            {children}
          </fieldset>
          {failed instanceof ApiError && failed.code !== 'VALIDATION' && <Notice tone="error">{errorMessage(failed)}</Notice>}
        </form>
      </section>
    );
  }
  const label = !flow.onContinue ? t('common.save') : flow.last ? t('details.saveContinuePhotos') : t('details.saveContinue');
  if (flow.bare) {
    // In a dialog (the demo's culture and lifestyle dialog, SCREEN-059): the dialog has the title; the fields and Save.
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <fieldset disabled={!canEdit || saving} className="m-form-grid">
          {children}
        </fieldset>
        {failed instanceof ApiError && failed.code !== 'VALIDATION' && <Notice tone="error">{errorMessage(failed)}</Notice>}
        {canEdit && (
          <button type="submit" className="m-btn mt-5" disabled={saving}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        )}
      </form>
    );
  }
  return (
    <Card className="scroll-mt-6">
      <h2 id={flow.id} tabIndex={-1} className="font-serif text-2xl outline-none">
        {title}
      </h2>
      {intro && <p className="mt-2 text-sm text-muted-foreground">{intro}</p>}
      <form
        className="mt-5 flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <fieldset disabled={!canEdit || saving} className="grid gap-5 sm:grid-cols-2">
          {children}
        </fieldset>
        {failed instanceof ApiError && failed.code !== 'VALIDATION' && <Notice tone="error">{errorMessage(failed)}</Notice>}
        {canEdit && (
          <div>
            <Button type="submit" className="h-11" disabled={saving}>
              {saving ? t('common.saving') : label}
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}

const full = 'sm:col-span-2';

function Essentials({ profile, flow }: { profile: ProfileView; flow: Flow }) {
  // Owner, 20 Nov 2026: this order, with height after education and the monthly income under it.
  const f = useStep(profile, [
    'displayName', 'gender', 'birthDate', 'maritalStatus', 'countryCode', 'region', 'city', 'occupation', 'education',
    'heightCm', 'incomeRange', 'religion', 'motherTongue', 'languages',
  ]);
  const inSriLanka = f.text('countryCode') === 'LK';
  flow.register?.(f.part());
  const { t } = useI18n();
  const { educationLabels, genderLabels, incomeLabels, maritalLabels, religionLabels } = useLabels();
  const countries = useCountries();
  const self = profile.management === 'self';
  const age = Number(f.text('birthDate')) || null;
  const height = Number(f.text('heightCm')) || null;
  return (
    <Step title={t('details.essentials.title')} intro={t('details.essentials.intro')} onSave={() => f.submit({}, flow.onContinue)} flow={flow} saving={f.saving} failed={f.failed} canEdit={profile.me.canEdit}>
      <TextField label={t(self ? 'details.name.self' : 'details.name')} maxLength={60} value={f.text('displayName')} onChange={f.set('displayName')} error={f.errors.displayName} />
      <SelectField label={t('details.gender')} value={f.text('gender')} onChange={f.set('gender')} options={options(genderLabels)} error={f.errors.gender} />
      <SelectField label={t('details.age')} hint={t('details.age.hint')} value={f.text('birthDate')} onChange={f.set('birthDate')} options={ageOptions(t, age)} error={f.errors.birthDate} />
      <SelectField label={t('details.marital')} value={f.text('maritalStatus')} onChange={f.set('maritalStatus')} options={options(maritalLabels)} error={f.errors.maritalStatus} />
      <Field label={t('details.country')} error={f.errors.countryCode}>
        {(id, describedBy) => (
          <CountryCombobox
            id={id}
            countries={countries}
            value={f.text('countryCode')}
            onChange={(code) => {
              if (code === f.text('countryCode')) return;
              f.set('countryCode')(code);
              f.set('region')('');
            }}
            invalid={Boolean(f.errors.countryCode)}
            describedBy={describedBy}
            placeholder={t('fields.typeToSearch')}
          />
        )}
      </Field>
      {inSriLanka ? (
        <SelectField
          label={t('details.district')}
          value={f.text('region')}
          onChange={f.set('region')}
          options={SRI_LANKA_DISTRICTS.map((district) => ({ value: district, label: suggestionLabel(t, 'district', district) }))}
          error={f.errors.region}
          keepUnknown
        />
      ) : (
        <TextField label={t('details.region')} maxLength={80} value={f.text('region')} onChange={f.set('region')} error={f.errors.region} />
      )}
      <TextField label={t('details.city')} optional maxLength={80} value={f.text('city')} onChange={f.set('city')} error={f.errors.city} />
      <ComboboxField
        label={t('details.occupation')}
        options={listOptions(t, 'occupation', OCCUPATIONS)}
        value={f.text('occupation')}
        onChange={f.set('occupation')}
        placeholder={t('fields.typeToSearch')}
        error={f.errors.occupation}
      />
      <SelectField
        label={t('details.education')}
        value={f.text('education')}
        onChange={f.set('education')}
        options={EDUCATION_LEVELS.map((level) => ({ value: level, label: educationLabels[level] }))}
        error={f.errors.education}
        keepUnknown
      />
      <SelectField label={t('details.height')} value={f.text('heightCm')} onChange={f.set('heightCm')} options={heightOptions(t, height)} error={f.errors.heightCm} />
      <SelectField
        label={t('details.income')}
        hint={t('details.income.hint')}
        value={f.text('incomeRange')}
        onChange={f.set('incomeRange')}
        options={options(incomeLabels)}
        error={f.errors.incomeRange}
      />
      <SelectField label={t('details.religion')} value={f.text('religion')} onChange={f.set('religion')} options={options(religionLabels)} error={f.errors.religion} />
      <ComboboxField
        label={t('details.motherTongue')}
        optional
        options={listOptions(t, 'spokenLanguage', SPOKEN_LANGUAGES)}
        value={f.text('motherTongue')}
        onChange={f.set('motherTongue')}
        placeholder={t('fields.typeToSearch')}
        error={f.errors.motherTongue}
      />
      <div className={full}>
        <TagPickerField
          label={t('details.languages')}
          max={10}
          maxLength={40}
          value={f.list('languages')}
          onChange={f.set('languages')}
          options={listOptions(t, 'spokenLanguage', SPOKEN_LANGUAGES)}
          placeholder={t('details.languages.placeholder')}
          error={f.errors.languages}
        />
      </div>
    </Step>
  );
}

function About({ profile, flow }: { profile: ProfileView; flow: Flow }) {
  const f = useStep(profile, ['bio', 'values', 'timeline', 'relocation', 'horoscopeImportance']);
  flow.register?.(f.part());
  const { t } = useI18n();
  const { horoscopeLabels, relocationLabels, timelineLabels, valueLabels } = useLabels();
  return (
    <Step
      title={t('details.about.title')}
      intro={t('details.about.intro')}
      onSave={() => f.submit({}, flow.onContinue)} flow={flow}
      saving={f.saving}
      failed={f.failed}
      canEdit={profile.me.canEdit}
    >
      <TextAreaField className={full} label={t('details.bio')} maxLength={600} value={f.text('bio')} onChange={f.set('bio')} error={f.errors.bio} />
      <div className={full}>
        <ChipPicker label={t('details.values')} max={5} value={f.list('values')} onChange={f.set('values')} options={PROFILE_VALUES.map((value) => ({ value, label: valueLabels[value] }))} error={f.errors.values} />
      </div>
      <SelectField label={t('details.timeline')} value={f.text('timeline')} onChange={f.set('timeline')} options={options(timelineLabels)} error={f.errors.timeline} />
      <SelectField label={t('details.relocation')} value={f.text('relocation')} onChange={f.set('relocation')} options={options(relocationLabels)} error={f.errors.relocation} />
      <SelectField label={t('details.horoscope')} value={f.text('horoscopeImportance')} onChange={f.set('horoscopeImportance')} options={options(horoscopeLabels)} error={f.errors.horoscopeImportance} />
    </Step>
  );
}

/** "Life Beyond Work" (owner, 20 Nov 2026): up to six hobbies or interests, from the list or the member's own words. */
function Beyond({ profile, flow }: { profile: ProfileView; flow: Flow }) {
  const f = useStep(profile, ['hobbies']);
  flow.register?.(f.part());
  const { t } = useI18n();
  return (
    <Step title={t('details.beyond.title')} intro={t('details.beyond.intro')} onSave={() => f.submit({}, flow.onContinue)} flow={flow} saving={f.saving} failed={f.failed} canEdit={profile.me.canEdit}>
      <div className={full}>
        <TagPickerField
          label={t('details.hobbies')}
          max={6}
          maxLength={50}
          allowCustom
          value={f.list('hobbies')}
          onChange={f.set('hobbies')}
          options={listOptions(t, 'hobby', HOBBIES)}
          placeholder={t('details.hobbies.placeholder')}
          hint={t('details.hobbies.hint')}
          error={f.errors.hobbies}
        />
      </div>
    </Step>
  );
}

function Family({ profile, flow }: { profile: ProfileView; flow: Flow }) {
  const f = useStep(profile, ['familyStory', 'motherName', 'motherOccupation', 'fatherName', 'fatherOccupation', 'sisters', 'brothers']);
  flow.register?.(f.part());
  const { t } = useI18n();
  const parents = listOptions(t, 'occupation', PARENT_OCCUPATIONS);
  return (
    <Step title={t('details.family.title')} intro={t('details.family.intro')} onSave={() => f.submit({}, flow.onContinue)} flow={flow} saving={f.saving} failed={f.failed} canEdit={profile.me.canEdit}>
      <TextAreaField className={full} label={t('details.familyStory')} maxLength={600} value={f.text('familyStory')} onChange={f.set('familyStory')} error={f.errors.familyStory} />
      <TextField label={t('details.motherName')} maxLength={80} value={f.text('motherName')} onChange={f.set('motherName')} error={f.errors.motherName} />
      <ComboboxField label={t('details.motherOccupation')} options={parents} value={f.text('motherOccupation')} onChange={f.set('motherOccupation')} placeholder={t('fields.typeToSearch')} error={f.errors.motherOccupation} />
      <TextField label={t('details.fatherName')} maxLength={80} value={f.text('fatherName')} onChange={f.set('fatherName')} error={f.errors.fatherName} />
      <ComboboxField label={t('details.fatherOccupation')} options={parents} value={f.text('fatherOccupation')} onChange={f.set('fatherOccupation')} placeholder={t('fields.typeToSearch')} error={f.errors.fatherOccupation} />
      <ListField label={t('details.sisters')} max={12} maxLength={100} placeholder={t('details.sisters.placeholder')} value={f.list('sisters')} onChange={f.set('sisters')} error={f.errors.sisters} />
      <ListField label={t('details.brothers')} max={12} maxLength={100} placeholder={t('details.brothers.placeholder')} value={f.list('brothers')} onChange={f.set('brothers')} error={f.errors.brothers} />
    </Step>
  );
}

/** The caste picker's "Other" choice; never stored. */
const OTHER = '__other';
const isListed = (list: readonly string[], value: string) => list.some((entry) => listKey(entry) === listKey(value));

function Lifestyle({ profile, flow }: { profile: ProfileView; flow: Flow }) {
  // Owner, 20 Nov 2026: required, in this order: diet, drinking, smoking, children, family involvement, community, caste.
  const f = useStep(profile, ['diet', 'drinking', 'smoking', 'childrenPlan', 'familyInvolvement', 'communityOpenness']);
  const savedCaste = profile.fields.caste?.value ?? '';
  // Section 6: "prefer not to say" is an explicit choice, and the default.
  const [share, setShare] = useState<'prefer_not' | 'share'>(savedCaste ? 'share' : 'prefer_not');
  // Owner, 7 Dec 2026 (D-R2): picked from the caste list; "Other", or a value typed before the list, is typed.
  const [caste, setCaste] = useState(savedCaste);
  const [otherCaste, setOtherCaste] = useState(Boolean(savedCaste) && !isListed(CASTES, savedCaste));
  const [consent, setConsent] = useState(Boolean(savedCaste));
  const wanted = share === 'share' ? caste.trim() : '';
  const casteChanged = wanted !== savedCaste;
  flow.register?.(f.part(casteChanged ? { caste: wanted ? { value: wanted, consent } : null } : {}));
  const { t } = useI18n();
  const { childrenLabels, communityLabels, dietLabels, habitLabels, involvementLabels } = useLabels();
  return (
    <Step
      title={t('details.lifestyle.title')}
      intro={t('details.lifestyle.intro')}
      onSave={() => f.submit(casteChanged ? { caste: wanted ? { value: wanted, consent } : null } : {}, flow.onContinue)}
      flow={flow}
      saving={f.saving}
      failed={f.failed}
      canEdit={profile.me.canEdit}
    >
      <SelectField label={t('details.diet')} value={f.text('diet')} onChange={f.set('diet')} options={options(dietLabels)} error={f.errors.diet} />
      <SelectField label={t('details.drinking')} value={f.text('drinking')} onChange={f.set('drinking')} options={options(habitLabels)} error={f.errors.drinking} />
      <SelectField label={t('details.smoking')} value={f.text('smoking')} onChange={f.set('smoking')} options={options(habitLabels)} error={f.errors.smoking} />
      <SelectField label={t('details.children')} value={f.text('childrenPlan')} onChange={f.set('childrenPlan')} options={options(childrenLabels)} error={f.errors.childrenPlan} />
      <SelectField label={t('details.involvement')} value={f.text('familyInvolvement')} onChange={f.set('familyInvolvement')} options={options(involvementLabels)} error={f.errors.familyInvolvement} />
      <SelectField label={t('details.community')} value={f.text('communityOpenness')} onChange={f.set('communityOpenness')} options={options(communityLabels)} error={f.errors.communityOpenness} />
      <fieldset className={`${full} flex flex-col gap-3 rounded-[12px] border border-dashed p-4`}>
        <legend className="px-1 text-[13px] font-semibold">
          {t('details.caste')} <span className="m-optional">{t('fields.optional')}</span>
        </legend>
        {(
          [
            ['prefer_not', t('details.caste.preferNot')],
            ['share', t('details.caste.share')],
          ] as const
        ).map(([value, text]) => (
          <label key={value} className="flex items-center gap-3 text-sm">
            <input
              type="radio"
              name={`caste-choice-${profile.id}`}
              checked={share === value}
              onChange={() => setShare(value)}
              className="size-4 accent-[var(--ui-purple)]"
            />
            {text}
          </label>
        ))}
        {share === 'share' && (
          <>
            <SelectField
              label={t('details.caste.label')}
              hint={t('details.caste.hint')}
              value={otherCaste ? OTHER : canonical(CASTES, caste)}
              onChange={(value) => {
                const other = value === OTHER;
                setOtherCaste(other);
                setCaste(other ? (isListed(CASTES, caste) ? '' : caste) : value);
              }}
              options={[...listOptions(t, 'caste', CASTES), { value: OTHER, label: t('details.caste.other') }]}
              error={otherCaste ? undefined : (f.errors.caste ?? f.errors['caste.value'])}
            />
            {otherCaste && (
              <TextField
                label={t('details.caste.otherLabel')}
                maxLength={80}
                value={caste}
                onChange={setCaste}
                error={f.errors.caste ?? f.errors['caste.value']}
              />
            )}
            <CheckboxField
              checked={consent}
              onChange={setConsent}
              error={f.errors['caste.consent']}
              label={t('details.caste.consent')}
            />
          </>
        )}
      </fieldset>
    </Step>
  );
}

const STEP_IDS = ['details-essentials', 'details-about', 'details-beyond', 'details-lifestyle', 'details-family'] as const;

/** Brings the next step into view and moves focus to its heading, so keyboard and screen-reader users follow too. */
function showStep(id: string) {
  const heading = document.getElementById(id);
  heading?.closest('section')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  heading?.focus({ preventScroll: true });
}

/** The details form in the setup wizard: The essentials, or Your story (about, family, lifestyle). */
export type DetailsPart = 'essentials' | 'story' | 'lifestyle';

/**
 * `onDone` (while setting up outside the wizard) makes each step "Save and continue", the last one going on with
 * `onDone`. `part` and `saves` put the form in the wizard: only that part's sections, no buttons, and `saves.current`
 * set to a function that saves them one after another and then calls `after` (stopping at the first problem).
 */
export function DetailsForm({ profile, onDone, part, saves, onSaved }: { profile: ProfileView; onDone?: () => void; part?: DetailsPart; saves?: { current: Save | null }; onSaved?: () => void }) {
  const { t } = useI18n();
  // One entry per part, by its id: a part registers again on every render of its own (each keystroke), and the newest
  // replaces the older one. Continue checks every part, then sends all their changes in ONE request: separate saves
  // one after another could meet a background refresh between them and be refused as stale (409).
  const parts = useRef(new Map<string, Part>()).current;
  const step = useMutation({
    mutationFn: (payload: Record<string, unknown>) => saveFields(profile, payload),
    onSuccess: async (updated) => {
      toast.success(say('common.saved'));
      await storeProfile(updated);
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      for (const each of parts.values()) each.fail(error.fields);
      if (Object.keys(error.fields).length) focusFirstProblem();
      if (error.code === 'VERSION_CONFLICT') void queryClient.invalidateQueries({ queryKey: keys.profile(profile.id) });
    },
  });
  if (saves) {
    saves.current = (after) => {
      const collected = [...parts.values()].map((each) => each.collect());
      if (collected.some((payload) => payload === null)) return;
      const payload = Object.assign({}, ...collected) as Record<string, unknown>;
      if (!Object.keys(payload).length) return after();
      step.mutate(payload, { onSuccess: () => after() });
    };
  }
  const flow = (index: number): Flow =>
    part === 'lifestyle'
      ? { id: STEP_IDS[index]!, bare: true, onContinue: onSaved }
      : saves
      ? // The essentials' heading and About's intro would repeat the wizard step's own title and lead.
        { id: STEP_IDS[index]!, register: (each) => void parts.set(STEP_IDS[index]!, each), heading: index > 0, intro: index > 1 }
      : {
          id: STEP_IDS[index]!,
          onContinue: onDone && (index === STEP_IDS.length - 1 ? onDone : () => showStep(STEP_IDS[index + 1]!)),
          last: index === STEP_IDS.length - 1,
        };
  const show = (which: DetailsPart) => !part || part === which;
  return (
    <div className="flex flex-col gap-6">
      {!profile.me.canEdit && <Notice>{t('details.viewOnly')}</Notice>}
      {saves && step.error instanceof ApiError && step.error.code !== 'VALIDATION' && <Notice tone="error">{errorMessage(step.error)}</Notice>}
      {show('essentials') && <Essentials profile={profile} flow={flow(0)} />}
      {/* Owner, 20 Nov 2026: about the candidate, life beyond work, lifestyle and community, then family. */}
      {show('story') && <About profile={profile} flow={flow(1)} />}
      {show('story') && <Beyond profile={profile} flow={flow(2)} />}
      {(show('story') || part === 'lifestyle') && <Lifestyle profile={profile} flow={flow(3)} />}
      {show('story') && <Family profile={profile} flow={flow(4)} />}
    </div>
  );
}
