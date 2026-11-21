/**
 * Form controls on the demo's markup (docs/UI-PARITY.md, phase ui-3): .m-field holds the label (in a span), the control
 * and a <small> hint; .m-check a checkbox and its text. Their look comes from the demo's stylesheets. Unlike the demo,
 * the label is a <label for> around the words only, so a hint or error is not read as part of the control's name; it
 * is linked with aria-describedby instead, and an error is announced.
 */
import { useId, useState, type ReactNode } from 'react';
import { DEFAULT_PHONE_COUNTRY, DIAL_CODES, formatNational, joinPhone, nationalDigits, needsDialCode, splitPhone } from '@fh/shared';
import { Check, ChevronDown } from 'lucide-react';
import 'flag-icons/css/flag-icons.min.css';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useCountries } from '@/features/profile/options';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

// The demo's stylesheets size and colour controls inside .m-field; this only makes them fill the column.
const control = 'block w-full';

type FieldProps = {
  label: string;
  hint?: string;
  error?: string;
  className?: string;
  /** Says "(optional)" after the label (owner, 20 Nov 2026: required fields are the rule, optional ones say so). */
  optional?: boolean;
  children: (id: string, describedBy?: string) => ReactNode;
};

export function Field({ label, hint, error, className, optional, children }: FieldProps) {
  const { t } = useI18n();
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('m-field', className)}>
      <span>
        <label htmlFor={id}>
          {label}
          {optional && <span className="m-optional"> {t('fields.optional')}</span>}
        </label>
      </span>
      {children(id, describedBy)}
      {hint && <small id={hintId}>{hint}</small>}
      {error && (
        <small id={errorId} role="alert" className="m-field-error">
          {error}
        </small>
      )}
    </div>
  );
}

type Common = { label: string; hint?: string; error?: string; className?: string; disabled?: boolean; optional?: boolean };

export function TextField({
  value,
  onChange,
  type = 'text',
  ...props
}: Common & { value: string; onChange: (value: string) => void; type?: string; placeholder?: string; autoComplete?: string; inputMode?: 'text' | 'numeric' | 'decimal' | 'email' | 'tel'; maxLength?: number; min?: number; max?: number; step?: string }) {
  const { label, hint, error, className, optional, ...input } = props;
  return (
    <Field label={label} hint={hint} error={error} className={className} optional={optional}>
      {(id, describedBy) => (
        <input
          id={id}
          type={type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={control}
          {...input}
        />
      )}
    </Field>
  );
}

/**
 * "Email or phone number" in one box. While what is typed is a bare number, a country-code dropdown appears on the
 * left (starting from the visitor's country); typing "@" or a number that already starts with "+" or "00" hides it.
 * The input element stays the same throughout, so focus and the caret do not jump when the dropdown appears.
 */
export function IdentityField({
  value,
  onChange,
  country,
  onCountryChange,
  phones,
  ...props
}: Common & {
  value: string;
  onChange: (value: string) => void;
  country: string;
  onCountryChange: (country: string) => void;
  /** Phone numbers are accepted here; without it the field is a plain email field. */
  phones: boolean;
  placeholder?: string;
  autoComplete?: string;
  maxLength?: number;
  type?: string;
}) {
  const { label, hint, error, className, optional, type = 'text', ...input } = props;
  const dialCode = phones && needsDialCode(value);
  return (
    <Field label={label} hint={hint} error={error} className={className} optional={optional}>
      {(id, describedBy) => (
        <div className="flex gap-2">
          {dialCode && <CountryCodePicker country={country} onChange={onCountryChange} disabled={input.disabled} />}
          <input
            id={id}
            type={type}
            inputMode={dialCode ? 'tel' : 'email'}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={control}
            {...input}
          />
        </div>
      )}
    </Field>
  );
}

/** A country's flag, from the bundled flag-icons set; decorative, the name is always beside it. */
export const Flag = ({ code }: { code: string }) => <span aria-hidden="true" className={`fi fi-${code.toLowerCase()} shrink-0 rounded-[2px]`} />;

/** The country dropdown of a phone number: flag and "+94", opening a searchable list of countries with their codes. */
export function CountryCodePicker({ country, onChange, disabled }: { country: string; onChange: (country: string) => void; disabled?: boolean }) {
  const { t } = useI18n();
  const countries = useCountries().filter(({ code }) => DIAL_CODES[code]);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const code = DIAL_CODES[country] ?? '';
  const needle = search.trim().toLowerCase().replace(/^\+/, '');
  const shown = needle ? countries.filter((option) => option.name.toLowerCase().includes(needle) || DIAL_CODES[option.code]!.startsWith(needle)) : countries;
  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch('');
      }}
    >
      {/* The flag picker is not in the demo (decision B2b); it takes the demo's picker look (.m-choice). */}
      <div className="w-[7rem] shrink-0">
        <PopoverTrigger
          type="button"
          disabled={disabled}
          aria-label={`${t('fields.phoneCountry')}: ${countries.find((option) => option.code === country)?.name ?? ''} +${code}`}
          className="m-choice"
        >
          <Flag code={country} />
          <span className="min-w-0 flex-1">+{code}</span>
          <ChevronDown aria-hidden="true" />
        </PopoverTrigger>
      </div>
      <PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))] p-0">
        <input
          type="search"
          autoFocus
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('fields.phoneSearch')}
          aria-label={t('fields.phoneSearch')}
          className="block w-full rounded-t-md border-b bg-transparent px-3 py-2.5 text-sm outline-hidden"
        />
        <ul role="listbox" aria-label={t('fields.phoneCountry')} className="max-h-64 overflow-y-auto py-1">
          {shown.map((option) => (
            <li key={option.code} role="option" aria-selected={option.code === country}>
              <button
                type="button"
                onClick={() => choose(option.code)}
                className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-[var(--ui-soft)] aria-selected:font-semibold"
                aria-selected={option.code === country}
              >
                <Flag code={option.code} />
                <span className="min-w-0 flex-1 truncate">{option.name}</span>
                <span className="text-muted-foreground">+{DIAL_CODES[option.code]}</span>
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">{t('fields.phoneNone')}</li>}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/**
 * A phone number: a country dropdown (flag, name and code, with search) and the number typed in groups
 * ("70 593 4920"). The value it hands up is the full international number ("+94705934920"), or '' while nothing
 * is typed.
 */
export function PhoneField({ value, onChange, ...props }: Common & { value: string; onChange: (value: string) => void; autoComplete?: string }) {
  const { label, hint, error, className, disabled } = props;
  const [country, setCountry] = useState(() => splitPhone(value)?.country ?? DEFAULT_PHONE_COUNTRY);
  const code = DIAL_CODES[country] ?? '';
  const digits = value.startsWith(`+${code}`) ? value.slice(code.length + 1) : '';
  const choose = (next: string) => {
    setCountry(next);
    onChange(joinPhone(next, digits));
  };
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(id, describedBy) => (
        <div className="flex gap-2">
          <CountryCodePicker country={country} onChange={choose} disabled={disabled} />
          <input
            id={id}
            type="tel"
            inputMode="tel"
            autoComplete={props.autoComplete ?? 'tel-national'}
            disabled={disabled}
            value={formatNational(digits)}
            onChange={(event) => onChange(joinPhone(country, nationalDigits(country, event.target.value)))}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={control}
          />
        </div>
      )}
    </Field>
  );
}

export function TextAreaField({
  value,
  onChange,
  rows = 5,
  maxLength,
  ...props
}: Common & { value: string; onChange: (value: string) => void; rows?: number; maxLength?: number; placeholder?: string }) {
  const { label, hint, error, className, ...input } = props;
  return (
    <Field label={label} hint={hint ?? (maxLength ? `${value.length}/${maxLength}` : undefined)} error={error} className={className}>
      {(id, describedBy) => (
        <textarea
          id={id}
          value={value}
          rows={rows}
          maxLength={maxLength}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(control, 'resize-y')}
          {...input}
        />
      )}
    </Field>
  );
}

export function SelectField<T extends string>({
  value,
  onChange,
  options,
  placeholder,
  keepUnknown = false,
  ...rest
}: Common & {
  value: T | '' | null;
  onChange: (value: T | '') => void;
  options: { value: T; label: string }[];
  placeholder?: string;
  /** A stored value that is not one of the options (an older free-text answer) is kept and shown as written. */
  keepUnknown?: boolean;
}) {
  const { label, hint, error, className, disabled, optional } = rest;
  const { t } = useI18n();
  const unknown = keepUnknown && value && !options.some((option) => option.value === value) ? value : null;
  return (
    <Field label={label} hint={hint} error={error} className={className} optional={optional}>
      {(id, describedBy) => (
        <select
          id={id}
          value={value ?? ''}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value as T | '')}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={control}
        >
          <option value="">{placeholder ?? t('fields.choose')}</option>
          {unknown && <option value={unknown}>{unknown}</option>}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** Pick several from a fixed list (values, languages), up to `max`. */
export function ChipPicker<T extends string>({
  label,
  hint,
  error,
  value,
  onChange,
  options,
  max,
}: { label: string; hint?: string; error?: string; value: T[]; onChange: (value: T[]) => void; options: { value: T; label: string }[]; max: number }) {
  const { t } = useI18n();
  const toggle = (item: T) =>
    onChange(value.includes(item) ? value.filter((v) => v !== item) : value.length < max ? [...value, item] : value);
  // The demo's value picker (.m-value-picker): pressed buttons with a tick, in a labelled group.
  const labelId = useId();
  return (
    <div className="m-field" role="group" aria-labelledby={labelId}>
      <span id={labelId}>{label}</span>
      <div className="m-value-picker">
        {options.map((option) => {
          const on = value.includes(option.value);
          return (
            <button key={option.value} type="button" aria-pressed={on} className={on ? 'selected' : undefined} onClick={() => toggle(option.value)}>
              {on && <Check size={13} aria-hidden="true" />}
              {option.label}
            </button>
          );
        })}
      </div>
      <small>{hint ?? t('fields.upTo', { max })}</small>
      {error && (
        <small role="alert" className="m-field-error">
          {error}
        </small>
      )}
    </div>
  );
}

/** A short free-text list (hobbies, siblings' occupations): type and press Add. */
export function ListField({
  label,
  hint,
  error,
  value,
  onChange,
  max,
  maxLength,
  placeholder,
}: { label: string; hint?: string; error?: string; value: string[]; onChange: (value: string[]) => void; max: number; maxLength: number; placeholder?: string }) {
  const id = useId();
  const { t } = useI18n();
  const add = (input: HTMLInputElement | null) => {
    const text = input?.value.trim() ?? '';
    if (!input || !text || value.length >= max || value.includes(text)) return;
    onChange([...value, text]);
    input.value = '';
  };
  return (
    <div className="m-field">
      <span>
        <label htmlFor={id}>{label}</label>
      </span>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {value.map((item) => (
            <li key={item} className="m-tag inline-flex items-center gap-1 pr-1">
              {item}
              <button
                type="button"
                className="rounded-full px-2 text-muted-foreground hover:bg-accent"
                aria-label={t('fields.remove', { item })}
                onClick={() => onChange(value.filter((v) => v !== item))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <input
          id={id}
          maxLength={maxLength}
          placeholder={placeholder}
          disabled={value.length >= max}
          className={control}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add(event.currentTarget);
            }
          }}
        />
        <button
          type="button"
          disabled={value.length >= max}
          className="m-btn m-secondary"
          onClick={() => add(document.getElementById(id) as HTMLInputElement | null)}
        >
          {t('fields.add')}
        </button>
      </div>
      <small>{hint ?? t('fields.upTo', { max })}</small>
      {error && (
        <small role="alert" className="m-field-error">
          {error}
        </small>
      )}
    </div>
  );
}

export function CheckboxField({ label, checked, onChange, error }: { label: ReactNode; checked: boolean; onChange: (checked: boolean) => void; error?: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="m-check">
        <input id={id} type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
        <span>{label}</span>
      </label>
      {error && (
        <p role="alert" className="m-error">
          {error}
        </p>
      )}
    </div>
  );
}
