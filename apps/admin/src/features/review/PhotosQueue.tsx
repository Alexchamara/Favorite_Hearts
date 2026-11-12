/**
 * Photos (both roles; OWNER-DECISIONS section 7): photos appear at once and are reviewed when reported. Serious
 * categories hide a photo after one report, others after three. Staff restore a wrongly hidden photo (its open
 * reports are dismissed with a note) or hide one themselves. Opening this queue is logged.
 */
import { useState } from 'react';
import { toast } from 'sonner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatWhen } from '@/lib/format';
import { ReasonAction } from '@admin/components/reason-action';
import { Card, Loading, Notice } from '@admin/components/shell';
import { errorMessage, post } from '@admin/lib/api';
import { useModerationPhotos } from '@admin/lib/queries';
import { queryClient } from '@admin/lib/query-client';
import { Empty } from './Empty';

const refresh = () => queryClient.invalidateQueries({ queryKey: ['moderation'] });

export function PhotosQueue() {
  const [show, setShow] = useState<'attention' | 'hidden'>('attention');
  const photos = useModerationPhotos(show);
  return (
    <Card>
      <h3>Photos</h3>
      <p>Reported photos, hidden ones first. Look at the photo itself, then restore it or keep it hidden.</p>
      <Tabs value={show} onValueChange={(value) => setShow(value as typeof show)} className="m-tabs">
        <TabsList aria-label="Show photos">
          <TabsTrigger value="attention">With open reports</TabsTrigger>
          <TabsTrigger value="hidden">All hidden</TabsTrigger>
        </TabsList>
      </Tabs>
      {photos.isPending ? (
        <Loading />
      ) : photos.isError ? (
        <Notice tone="error">{errorMessage(photos.error)}</Notice>
      ) : photos.data.length === 0 ? (
        <Empty title="Nothing to review." text="Reported photos appear here." />
      ) : (
        <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Photos to review">
          {photos.data.map((item) => (
            <li key={item.id} className="rounded-[14px] border p-3">
              <img src={item.url} alt={`Photo ${item.slot + 1} of ${item.profileName ?? 'a profile'}`} className="aspect-[3/4] w-full rounded-[10px] object-cover" />
              <p className="mt-2 text-sm font-semibold">{item.profileName ?? 'Untitled profile'}</p>
              <p className="text-sm">
                {[
                  item.hidden ? (item.staffHidden ? 'hidden by staff' : 'hidden by reports') : 'shown',
                  item.openReports > 0 && `${item.openReports} open report${item.openReports === 1 ? '' : 's'}: ${item.categories.join(', ')}`,
                  item.upheldReports > 0 && `${item.upheldReports} upheld`,
                  item.firstReportedAt && `since ${formatWhen(item.firstReportedAt)}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {(item.hidden || item.openReports > 0) && (
                  <ReasonAction
                    label="Restore"
                    title="Show this photo again?"
                    explain="Its open reports are dismissed with your note, and it shows again unless a report about it was upheld."
                    reasonLabel="Note (the reports are dismissed with it)"
                    run={(note) => post<{ dismissed: number; hidden: boolean }>(`/moderation/photos/${item.id}/restore`, { note })}
                    done={async (result) => {
                      toast[result.hidden ? 'error' : 'success'](result.hidden ? 'Still hidden: a report about it was upheld.' : 'Shown again.');
                      await refresh();
                    }}
                  />
                )}
                {!item.staffHidden && (
                  <ReasonAction
                    label="Hide"
                    title="Hide this photo?"
                    explain="It stays hidden whatever its reports say, until a staff member restores it."
                    destructive
                    run={(reason) => post(`/moderation/photos/${item.id}/hide`, { reason })}
                    done={async () => {
                      toast.success('Hidden.');
                      await refresh();
                    }}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
