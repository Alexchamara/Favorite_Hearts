/** The payer's country of residence as the owner sees it (pricing v1.1; drizzle/0047_residence_rules.sql). */
import { sql } from 'drizzle-orm';
import type { Context } from 'hono';
import type { OwnerResidenceView } from '@fh/shared';
import { isoDate, type AppEnv } from '../http.ts';
import { rows } from './profile-view.ts';

export type ResidenceRow = {
  user_id: string;
  name: string;
  country: string | null;
  status: OwnerResidenceView['status'];
  confirmed_at: string | Date | null;
  confirmed_by: string | null;
  note: string | null;
  requested_country: string | null;
  request_reason: string | null;
  requested_at: string | Date | null;
  decline_reason: string | null;
};

export const residenceSelect = sql`
  select a.user_id, u.name, a.residence_country as country, a.residence_status::text as status,
         a.residence_confirmed_at as confirmed_at, nullif(cu.name, '') as confirmed_by, a.residence_note as note,
         a.residence_requested_country as requested_country, a.residence_request_reason as request_reason,
         a.residence_requested_at as requested_at, a.residence_decline_reason as decline_reason
  from member_account a
  join auth_user u on u.id = a.user_id
  left join auth_user cu on cu.id = a.residence_confirmed_by_user_id`;

export const ownerResidence = (row: ResidenceRow): OwnerResidenceView => ({
  country: row.country,
  status: row.status,
  confirmedAt: isoDate(row.confirmed_at),
  confirmedBy: row.confirmed_by,
  note: row.note,
  requestedCountry: row.requested_country,
  requestReason: row.request_reason,
  requestedAt: isoDate(row.requested_at),
  declineReason: row.decline_reason,
});

export async function residenceOf(c: Context<AppEnv>, userId: string): Promise<OwnerResidenceView | null> {
  const [row] = rows<ResidenceRow>(await c.var.deps.db.execute(sql`${residenceSelect} where a.user_id = ${userId}`));
  return row ? ownerResidence(row) : null;
}
