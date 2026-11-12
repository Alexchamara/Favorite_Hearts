/**
 * Emails (owner only; docs/ADMIN-PANEL-PLAN.md, phase admin-5): the outbox the notifications.send job delivers from.
 * A failed email can be sent again, and a queued or failed one stopped. Members appear by name and a masked address;
 * the contents are never shown here.
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatWhen } from '@/lib/format';
import { Card, Loading, Notice } from '@admin/components/shell';
import { errorMessage, post } from '@admin/lib/api';
import { useMessages, type OutboxMessage } from '@admin/lib/queries';
import { queryClient } from '@admin/lib/query-client';
import { Empty } from './Empty';

const STATUSES = [
  ['failed', 'Failed'],
  ['queued', 'Waiting'],
  ['sent', 'Sent'],
  ['cancelled', 'Stopped'],
] as const;

const TEMPLATES: Record<string, string> = {
  payment_approved: 'Payment approved',
  payment_rejected: 'Payment not accepted',
  payment_held: 'Payment on hold',
  payment_refunded: 'Payment refunded',
  plan_expiring: 'Plan ending soon',
  plan_ended: 'Plan ended',
  profile_handed_over: 'Profile handed over',
  profile_deleted: 'Profile deleted',
  security_alert: 'Security alert',
};

const refresh = () => queryClient.invalidateQueries({ queryKey: ['messages'] });

export function MessagesAdmin() {
  const [status, setStatus] = useState<(typeof STATUSES)[number][0]>('failed');
  const list = useMessages(status);
  return (
    <Card>
      <h3>Emails</h3>
      <p>Emails to members and security alerts, as they wait, go out or fail. A failed email is tried 5 times before it stops.</p>
      <Tabs value={status} onValueChange={(value) => setStatus(value as typeof status)} className="m-tabs">
        <TabsList aria-label="Show emails">
          {STATUSES.map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Notice tone="error">{errorMessage(list.error)}</Notice>
      ) : list.data.length === 0 ? (
        <Empty title="Nothing here." text={status === 'failed' ? 'No email has failed.' : 'No emails in this state.'} />
      ) : (
        list.data.map((message) => <MessageRow key={message.id} message={message} />)
      )}
    </Card>
  );
}

function MessageRow({ message }: { message: OutboxMessage }) {
  const retry = useMutation({ mutationFn: () => post(`/messages/${message.id}/retry`, {}), onSuccess: async () => { toast.success('It will be sent again.'); await refresh(); } });
  const cancel = useMutation({ mutationFn: () => post(`/messages/${message.id}/cancel`, {}), onSuccess: async () => { toast.success('Stopped.'); await refresh(); } });
  const to = message.to.kind === 'security_mailbox' ? `security mailbox (${message.to.address})` : [message.to.name, message.to.address ?? 'no email address'].filter(Boolean).join(', ');
  return (
    <div className="m-person-row">
      <div className="m-row-copy">
        <strong>{TEMPLATES[message.template] ?? message.template}</strong>
        <p>
          To {to} · made {formatWhen(message.createdAt)}
          {message.sentAt ? ` · sent ${formatWhen(message.sentAt)}` : ''} · {message.attempts} attempt{message.attempts === 1 ? '' : 's'}
          {message.lastError ? ` · last error: ${message.lastError}` : ''}
        </p>
        {(retry.isError || cancel.isError) && <Notice tone="error">{errorMessage(retry.error ?? cancel.error)}</Notice>}
      </div>
      <div className="flex flex-wrap gap-2">
        {(message.status === 'failed' || message.status === 'cancelled') && (
          <button type="button" className="m-btn m-secondary" disabled={retry.isPending} onClick={() => retry.mutate()}>
            Send again
          </button>
        )}
        {(message.status === 'failed' || message.status === 'queued') && (
          <button type="button" className="m-btn m-secondary" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            Stop
          </button>
        )}
      </div>
    </div>
  );
}
