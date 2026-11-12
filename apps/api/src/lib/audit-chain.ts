/**
 * Checking the audit trail (docs/ADMIN-PANEL-PLAN.md, layer 9). app.audit_chain_check() finds rows whose hash no
 * longer matches (edited), rows pointing at a hash that is gone (removed outside the retention sweep) and forks. On
 * top of that, the newest hash recorded by the previous check must still exist: the chain alone cannot show that its
 * newest rows were removed. Each check is kept in audit_anchor; a failed one is audited and emails the owner.
 */
import { desc, sql } from 'drizzle-orm';
import type { Config } from '../config.ts';
import { auditAnchor } from '../db/schema/operations.ts';
import type { Db } from '../db/types.ts';
import { auditSystem } from './audit.ts';
import { log } from './log.ts';
import { rows } from './profile-view.ts';
import { securityAlert } from './security-alerts.ts';

export type ChainCheck = {
  ok: boolean;
  rows: number;
  edited: number[];
  broken: number[];
  forked: number[];
  headFound: boolean;
  /** Whether the newest hash of the previous check is still in the trail (or there was no previous check). */
  previousHeadFound: boolean;
  checkedAt: string;
};

export async function checkAuditChain(
  { db, config }: { db: Db; config: Pick<Config, 'securityAlertEmail'> },
  by: { userId: string; role: string } | null = null,
): Promise<ChainCheck> {
  const [check] = rows<{ r: Omit<ChainCheck, 'previousHeadFound' | 'checkedAt'> & { starts: number }; head: string | null }>(
    await db.execute(sql`select app.audit_chain_check() as r, (select row_hash from app.audit_chain_head where only_row) as head`),
  );
  const [previous] = await db.select().from(auditAnchor).orderBy(desc(auditAnchor.checkedAt)).limit(1);
  let previousHeadFound = true;
  if (previous?.headHash) {
    const [found] = rows<{ found: boolean }>(
      await db.execute(sql`select exists (select 1 from audit_event where row_hash = ${previous.headHash})
                              or exists (select 1 from audit_tombstone where row_hash = ${previous.headHash}) as found`),
    );
    previousHeadFound = Boolean(found?.found);
  }
  const r = check!.r;
  const result: ChainCheck = {
    ok: Boolean(r.ok) && previousHeadFound,
    rows: Number(r.rows),
    edited: (r.edited ?? []).map(Number),
    broken: (r.broken ?? []).map(Number),
    forked: (r.forked ?? []).map(Number),
    headFound: Boolean(r.headFound),
    previousHeadFound,
    checkedAt: new Date().toISOString(),
  };
  await db.insert(auditAnchor).values({ ok: result.ok, headHash: check!.head, rows: result.rows, result, checkedByUserId: by?.userId ?? null });
  if (!result.ok) {
    log.error('audit.chain_broken', { edited: result.edited.length, broken: result.broken.length, forked: result.forked.length, previousHeadFound });
    await auditSystem(db, {
      action: 'audit.chain_broken',
      entityType: 'audit_event',
      actor: by,
      metadata: { edited: result.edited.slice(0, 20), broken: result.broken.slice(0, 20), forked: result.forked.slice(0, 20), previousHeadFound },
    });
    await securityAlert(db, config, {
      key: `chain:${result.checkedAt}`,
      kind: 'audit_chain_broken',
      details: {
        edited: String(result.edited.length),
        unlinked: String(result.broken.length),
        forked: String(result.forked.length),
        'newest rows still there': previousHeadFound ? 'yes' : 'no',
      },
    });
  }
  return result;
}

export async function latestChainCheck(db: Db) {
  const [latest] = await db.select().from(auditAnchor).orderBy(desc(auditAnchor.checkedAt)).limit(1);
  return latest ? (latest.result as ChainCheck) : null;
}
