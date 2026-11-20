/**
 * Picking one value from a long list by typing (owner, 20 Nov 2026: country, occupation, parents' professions, mother
 * tongue). The WAI-ARIA combobox with a list popup, first built for the entry's country (country-combobox.tsx): typing
 * filters the list (words that start with the text first, then words that contain it; the English word matches too, so
 * a Sinhala screen still finds "Doctor"), arrows move the highlighted option, Enter or a tap picks it, Escape closes the
 * list (a second Escape clears the choice). Looks: .fh-combobox in parity.css.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { Field } from './fields';

export type ComboOption = { value: string; label: string; icon?: ReactNode };

export const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();

/** The options matching `text`: labels or values that start with it first, then ones that contain it. */
export function matching(options: ComboOption[], text: string): ComboOption[] {
  const needle = fold(text);
  if (!needle) return options;
  const hit = (option: ComboOption, how: 'starts' | 'contains') =>
    [option.label, option.value].some((word) => {
      const folded = fold(word);
      return how === 'starts' ? folded.startsWith(needle) || folded.split(/\s+/).some((part) => part.startsWith(needle)) : folded.includes(needle);
    });
  const starts = options.filter((option) => hit(option, 'starts'));
  const contains = options.filter((option) => !starts.includes(option) && hit(option, 'contains'));
  return [...starts, ...contains];
}

export function Combobox({
  id,
  options,
  value,
  onChange,
  invalid,
  describedBy,
  placeholder,
  listLabel,
  noneText,
}: {
  id: string;
  options: ComboOption[];
  /** The chosen option's value, or '' while none is chosen. A value not in the list is shown as written. */
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  describedBy?: string;
  placeholder?: string;
  /** The list's accessible name, e.g. the field's label. */
  listLabel: string;
  noneText?: string;
}) {
  const { t } = useI18n();
  const listId = useId();
  const chosen = options.find((option) => option.value === value);
  const shownAs = chosen?.label ?? value;
  const [text, setText] = useState(shownAs);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  // A value set from outside (a reload, a language change) shows its own label.
  useEffect(() => {
    if (!open) setText(shownAs);
  }, [shownAs, open]);

  const shown = useMemo(() => (text === shownAs ? options : matching(options, text)), [options, text, shownAs]);

  const show = (index: number) => {
    setActive(index);
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  };
  const pick = (option: ComboOption) => {
    setText(option.label);
    onChange(option.value);
    setOpen(false);
  };

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        show(Math.max(0, shown.findIndex((option) => option.value === value)));
        return;
      }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      show(Math.min(shown.length - 1, Math.max(0, active + step)));
    } else if (event.key === 'Enter' && open && shown[active]) {
      event.preventDefault();
      pick(shown[active]);
    } else if (event.key === 'Escape') {
      if (open) setOpen(false);
      else {
        setText('');
        onChange('');
      }
    } else if (event.key === 'Tab' && open) {
      setOpen(false);
    }
  }

  return (
    <div className="fh-combobox">
      <input
        id={id}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && shown[active] ? `${listId}-${active}` : undefined}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
          setActive(0);
          // A typed word that matches an option exactly chooses it; otherwise the earlier choice stays until one is picked.
          const exact = options.find((option) => fold(option.label) === fold(event.target.value) || fold(option.value) === fold(event.target.value));
          if (exact) onChange(exact.value);
        }}
        // The chosen label is selected, so typing replaces it and starts a fresh search.
        onFocus={(event) => {
          event.currentTarget.select();
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          // Emptied: no choice. Half a word typed: what is chosen comes back, so the field never shows a value it does not hold.
          if (!text.trim()) onChange('');
          else setText(shownAs);
        }}
        onKeyDown={keyDown}
      />
      <ChevronDown className="fh-combobox-icon" aria-hidden="true" />
      <ul id={listId} ref={list} role="listbox" aria-label={listLabel} hidden={!open}>
        {shown.map((option, index) => (
          <li
            key={option.value}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={option.value === value}
            data-active={index === active ? '' : undefined}
            // mousedown, not click: the input keeps focus, and blur does not close the list before the pick.
            onMouseDown={(event) => {
              event.preventDefault();
              pick(option);
            }}
            onMouseMove={() => index !== active && setActive(index)}
          >
            {option.icon}
            <span>{option.label}</span>
          </li>
        ))}
        {shown.length === 0 && (
          <li role="presentation" className="fh-combobox-none">
            {noneText ?? t('fields.noMatch')}
          </li>
        )}
      </ul>
      {/* Screen readers hear how many options match while typing. */}
      <span className="sr-only" role="status">
        {open ? t('fields.matches', { count: shown.length }) : ''}
      </span>
    </div>
  );
}

/** A labelled combobox in the form's field layout. */
export function ComboboxField({
  label,
  hint,
  error,
  className,
  optional,
  ...props
}: { label: string; hint?: string; error?: string; className?: string; optional?: boolean } & Omit<Parameters<typeof Combobox>[0], 'id' | 'invalid' | 'describedBy' | 'listLabel'>) {
  return (
    <Field label={label} hint={hint} error={error} className={className} optional={optional}>
      {(id, describedBy) => <Combobox id={id} invalid={Boolean(error)} describedBy={describedBy} listLabel={label} {...props} />}
    </Field>
  );
}
