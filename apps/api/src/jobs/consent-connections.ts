/**
 * consent.connections_end (owner, 2 Dec 2026): when a candidate withdraws consent, the profile is hidden and its
 * pending requests withdrawn at once; its connections end once the owner's grace (consent_withdrawal_grace_days) has
 * passed. Daily; runs as the system (not fh_app); logs the count only.
 */
import { sql } from 'drizzle-orm';
import type { Db } from '../db/types.ts';
import { log } from '../lib/log.ts';
import { rows } from '../lib/profile-view.ts';

export async function endWithdrawnConnections({ db }: { db: Db }): Promise<{ ended: number }> {
  const [row] = rows<{ ended: number }>(await db.execute(sql`select app.end_withdrawn_connections() as ended`));
  const ended = Number(row?.ended ?? 0);
  log.info('consent.connections_end', { ended });
  return { ended };
}
