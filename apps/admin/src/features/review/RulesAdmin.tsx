/**
 * Rules (owner only; docs/ADMIN-PANEL-PLAN.md, phase admin-6): the limits that were fixed in the code and can now be
 * changed, each within safe bounds, with a reason, a fresh passkey or code, and a record in the audit trail. The
 * database uses a new value at once; the member app within a few minutes. The public website keeps showing the decided
 * values until it is rebuilt.
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { SelectField, TextAreaField, TextField } from '@/components/form/fields';
import { Button } from '@/components/ui/button';
import { formatWhen } from '@/lib/format';
import { Card, Loading, Notice } from '@admin/components/shell';
import { errorMessage, put } from '@admin/lib/api';
import { keys, useSettings, type RuleChange, type RuleSetting } from '@admin/lib/queries';
import { queryClient } from '@admin/lib/query-client';

const ON_OFF = [
  { value: '1', label: 'On' },
  { value: '0', label: 'Off' },
];

/** "7 → 10", or "On → Off". */
function changeWords(settings: RuleSetting[], change: RuleChange): string {
  const words = (value: number | null) => (value !== null && settings.find((s) => s.key === change.key)?.onOff ? (value === 1 ? 'On' : 'Off') : String(value));
  return `${words(change.before)} → ${words(change.after)}`;
}

export function RulesAdmin() {
  const settings = useSettings();
  if (settings.isPending) return <Loading />;
  if (settings.isError) return <Notice tone="error">{errorMessage(settings.error)}</Notice>;
  const labels = new Map(settings.data.settings.map((s) => [s.key, s.label]));
  return (
    <div className="flex flex-col gap-6">
      <Notice title="Change rules carefully">
        Members see a new value at once in the app. The public website still names the decided values until it is rebuilt, so tell the developer
        when you change a rule its pages mention. Each change needs a reason and is kept in the audit trail.
      </Notice>
      {settings.data.settings.map((setting) => (
        <RuleCard key={setting.key} setting={setting} />
      ))}
      <Card>
        <h3>Changes</h3>
        {settings.data.changes.length === 0 ? (
          <p>No rule has been changed yet: all are as decided.</p>
        ) : (
          <ul className="text-sm">
            {settings.data.changes.map((change, index) => (
              <li key={`${change.at}-${index}`}>
                {formatWhen(change.at)} · <strong>{labels.get(change.key) ?? change.key}</strong>: {changeWords(settings.data.settings, change)}
                {change.by ? ` · ${change.by}` : ''}
                {change.reason ? ` · “${change.reason}”` : ''}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** A rule's value in words: "7 days", or On / Off. */
const inWords = (setting: RuleSetting, value: number) => (setting.onOff ? (value === 1 ? 'On' : 'Off') : `${value} ${setting.unit}`);

function RuleCard({ setting }: { setting: RuleSetting }) {
  const [value, setValue] = useState(String(setting.value));
  const [reason, setReason] = useState('');
  const number = Number(value);
  const valid = Number.isInteger(number) && number >= setting.min && number <= setting.max;
  const changed = valid && number !== setting.value;
  const save = useMutation({
    mutationFn: () => put(`/settings/${setting.key}`, { value: number, reason: reason.trim() }),
    onSuccess: async () => {
      toast.success(`${setting.label}: now ${inWords(setting, number)}.`);
      setReason('');
      await queryClient.invalidateQueries({ queryKey: keys.settings });
    },
  });
  return (
    <Card>
      <span className="m-kicker uppercase">{setting.source}</span>
      <h3>{setting.label}</h3>
      <p>{setting.help}</p>
      <p className="mt-1 text-sm">
        Now <strong>{inWords(setting, setting.value)}</strong>
        {setting.value !== setting.default ? ` (decided: ${setting.onOff ? inWords(setting, setting.default) : setting.default})` : ' (as decided)'}
        {setting.updatedBy && setting.updatedAt ? ` · changed by ${setting.updatedBy}, ${formatWhen(setting.updatedAt)}` : ''}
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-[160px_1fr]">
        {setting.onOff ? (
          <SelectField label="New value" value={value} onChange={setValue} options={ON_OFF} />
        ) : (
          <TextField
            label={`New value (${setting.min}–${setting.max})`}
            type="number"
            inputMode="numeric"
            min={setting.min}
            max={setting.max}
            value={value}
            onChange={setValue}
            error={value !== '' && !valid ? `From ${setting.min} to ${setting.max}.` : undefined}
          />
        )}
        <TextAreaField label="Reason (kept in the audit trail)" rows={2} maxLength={300} value={reason} onChange={setReason} />
      </div>
      {save.isError && <Notice tone="error">{errorMessage(save.error)}</Notice>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button className="h-11" disabled={!changed || reason.trim().length < 3 || save.isPending} onClick={() => save.mutate()}>
          Save
        </Button>
        {setting.value !== setting.default && (
          <Button variant="outline" className="h-11" onClick={() => setValue(String(setting.default))}>
            Back to the decided {setting.onOff ? inWords(setting, setting.default) : setting.default}
          </Button>
        )}
      </div>
    </Card>
  );
}
