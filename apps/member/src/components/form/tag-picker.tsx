/**
 * Several values picked by typing (owner, 20 Nov 2026: spoken languages; hobbies, where the member may also add their
 * own words). The chosen ones are tags with a Remove button each; under them, the combobox (combobox.tsx) lists the
 * options not chosen yet. Enter or a tap adds the highlighted one; with `allowCustom`, the typed words can be added as
 * they are. At the limit the box is disabled and says so. Every change is announced.
 */
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { fold, matching, type ComboOption } from './combobox';

export function TagPickerField({
  label,
  hint,
  error,
  value,
  onChange,
  options,
  max,
  maxLength = 50,
  allowCustom = false,
  placeholder,
}: {
  label: string;
  hint?: string;
  error?: string;
  /** The chosen values, as stored. A value not in `options` is shown as written. */
  value: string[];
  onChange: (value: string[]) => void;
  options: ComboOption[];
  max: number;
  maxLength?: number;
  allowCustom?: boolean;
  placeholder?: string;
}) {
  const { t } = useI18n();
  const id = useId();
  const listId = useId();
  const hintId = `${id}-hint`;
  const errorId = error ? `${id}-error` : undefined;
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [said, setSaid] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const full = value.length >= max;
  const labelOf = (item: string) => options.find((option) => option.value === item)?.label ?? item;

  const free = useMemo(() => options.filter((option) => !value.some((item) => fold(item) === fold(option.value))), [options, value]);
  const shown = useMemo(() => {
    const found = matching(free, text);
    const typed = text.trim();
    const known = [...options, ...value.map((item) => ({ value: item, label: item }))].some(
      (option) => fold(option.label) === fold(typed) || fold(option.value) === fold(typed),
    );
    // The member's own words, offered after the list's matches (so Enter on "cook" takes "Cooking") when nothing in the
    // list is exactly what they typed; first only when nothing matches.
    return allowCustom && typed && !known ? [...found, { value: typed, label: t('fields.addCustom', { item: typed }), custom: true }] : found;
  }, [free, text, allowCustom, options, value, t]);

  const add = (option: ComboOption & { custom?: boolean }) => {
    if (full) return;
    const item = option.custom ? option.value.slice(0, maxLength) : option.value;
    if (value.some((existing) => fold(existing) === fold(item))) return;
    const next = [...value, item];
    onChange(next);
    setText('');
    setActive(0);
    setSaid(t('fields.added', { item: labelOf(item), count: next.length, max }));
    if (next.length >= max) setOpen(false);
  };
  const remove = (item: string) => {
    onChange(value.filter((existing) => existing !== item));
    setSaid(t('fields.removed', { item: labelOf(item) }));
  };
  const show = (index: number) => {
    setActive(index);
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  };

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) return setOpen(true);
      show(Math.min(shown.length - 1, Math.max(0, active + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (open && shown[active]) add(shown[active]);
    } else if (event.key === 'Escape') {
      if (open) setOpen(false);
      else setText('');
    } else if (event.key === 'Backspace' && !text && value.length) {
      remove(value[value.length - 1]!);
    } else if (event.key === 'Tab' && open) {
      setOpen(false);
    }
  }

  return (
    <div className="m-field">
      <span>
        <label htmlFor={id}>{label}</label>
      </span>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={t('fields.chosen', { field: label })}>
          {value.map((item) => (
            <li key={item} className="m-tag inline-flex items-center gap-1 pr-1">
              {labelOf(item)}
              <button
                type="button"
                className="grid size-6 place-items-center rounded-full text-muted-foreground hover:bg-accent"
                aria-label={t('fields.remove', { item: labelOf(item) })}
                onClick={() => remove(item)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="fh-combobox">
        <input
          id={id}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open && !full}
          aria-controls={listId}
          aria-activedescendant={open && shown[active] ? `${listId}-${active}` : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hintId, errorId].filter(Boolean).join(' ')}
          autoComplete="off"
          spellCheck={false}
          maxLength={maxLength}
          disabled={full}
          placeholder={full ? t('fields.limitReached', { max }) : placeholder}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={keyDown}
        />
        <Plus className="fh-combobox-icon" aria-hidden="true" />
        <ul id={listId} ref={list} role="listbox" aria-label={label} hidden={!open || full}>
          {shown.map((option, index) => (
            <li
              key={`${'custom' in option ? 'custom:' : ''}${option.value}`}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={false}
              data-active={index === active ? '' : undefined}
              onMouseDown={(event) => {
                event.preventDefault();
                add(option);
              }}
              onMouseMove={() => index !== active && setActive(index)}
            >
              <span>{option.label}</span>
            </li>
          ))}
          {shown.length === 0 && (
            <li role="presentation" className="fh-combobox-none">
              {t('fields.noMatch')}
            </li>
          )}
        </ul>
      </div>
      <small id={hintId}>{hint ?? t('fields.upTo', { max })}</small>
      {error && (
        <small id={errorId} role="alert" className="m-field-error">
          {error}
        </small>
      )}
      <span className="sr-only" role="status">
        {said || (open && !full ? t('fields.matches', { count: shown.length }) : '')}
      </span>
    </div>
  );
}
