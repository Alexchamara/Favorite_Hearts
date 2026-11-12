/**
 * A change that needs a written reason (kept in the audit trail, and in the alert where there is one). `confirmWord`
 * makes the person type a word first, for what cannot be undone (a ban).
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { TextAreaField, TextField } from '@/components/form/fields';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Notice } from '@admin/components/shell';
import { errorMessage } from '@admin/lib/api';

export function ReasonAction<T>({
  label,
  title,
  explain,
  run,
  done,
  destructive,
  confirmWord,
  reasonLabel = 'Reason (kept in the audit trail)',
}: {
  label: string;
  title: string;
  explain: string;
  run: (reason: string) => Promise<T>;
  done: (result: T) => void | Promise<void>;
  destructive?: boolean;
  confirmWord?: string;
  reasonLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const action = useMutation({
    mutationFn: () => run(reason.trim()),
    onSuccess: async (result) => {
      setOpen(false);
      setReason('');
      setTyped('');
      await done(result);
    },
  });
  const ready = reason.trim().length >= 3 && (!confirmWord || typed.trim() === confirmWord);
  return (
    <>
      <button type="button" className="m-btn m-secondary" onClick={() => setOpen(true)}>
        {label}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{explain}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            {action.isError && <Notice tone="error">{errorMessage(action.error)}</Notice>}
            <TextAreaField label={reasonLabel} rows={3} maxLength={300} value={reason} onChange={setReason} />
            {confirmWord && <TextField label={`Type ${confirmWord} to confirm`} value={typed} onChange={setTyped} autoComplete="off" />}
            <Button variant={destructive ? 'destructive' : 'default'} className="h-11 self-start" disabled={action.isPending || !ready} onClick={() => action.mutate()}>
              {label}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
