/**
 * A country picked by typing and choosing from the list (the entry's "Your country", SCREEN-022, and the profile's
 * country since 20 Nov 2026): the shared combobox (combobox.tsx) with each country's flag.
 */
import { useMemo } from 'react';
import { Flag } from '@/components/form/fields';
import { useI18n } from '@/lib/i18n';
import { Combobox } from './combobox';

type Country = { code: string; name: string };

export function CountryCombobox({
  id,
  countries,
  value,
  onChange,
  invalid,
  describedBy,
  placeholder,
}: {
  id: string;
  countries: Country[];
  /** The chosen country's code, or '' while none is chosen. */
  value: string;
  onChange: (code: string) => void;
  invalid?: boolean;
  describedBy?: string;
  placeholder?: string;
}) {
  const { t } = useI18n();
  const options = useMemo(() => countries.map((country) => ({ value: country.code, label: country.name, icon: <Flag code={country.code} /> })), [countries]);
  return (
    <Combobox
      id={id}
      options={options}
      value={value}
      onChange={onChange}
      invalid={invalid}
      describedBy={describedBy}
      placeholder={placeholder}
      listLabel={t('entry.locale.country')}
      noneText={t('fields.phoneNone')}
    />
  );
}
