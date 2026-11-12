/**
 * The owner's rules, live (packages/shared/src/settings.ts; docs/ADMIN-PANEL-PLAN.md, phase admin-6). Read from
 * platform_setting at most every 30 seconds per database, and filled into the text placeholders on every request, so
 * messages and emails name the rule as it is now. A change on the admin site clears the cache of this process; other
 * API processes see it within 30 seconds. The database rules read the table themselves (app.setting_int).
 */
import { applyRulesToTexts, DEFAULT_RULES, SETTING_KEYS, type RuleValues, type SettingKey } from '@fh/shared';
import { platformSetting } from '../db/schema/operations.ts';
import type { Db } from '../db/types.ts';

const TTL_MS = 30_000;
const cache = new WeakMap<object, { values: RuleValues; at: number }>();

export async function liveRules(db: Db): Promise<RuleValues> {
  const cached = cache.get(db);
  if (cached && Date.now() - cached.at < TTL_MS) return cached.values;
  const values: RuleValues = { ...DEFAULT_RULES };
  try {
    for (const row of await db.select().from(platformSetting)) {
      if ((SETTING_KEYS as string[]).includes(row.key)) values[row.key as SettingKey] = row.value;
    }
  } catch {
    // A database behind the migrations has no table yet: the decided defaults apply.
  }
  cache.set(db, { values, at: Date.now() });
  return values;
}

export function forgetRules(db: Db): void {
  cache.delete(db);
}

/** For the request: the values, also filled into the texts this request renders. */
export async function rulesForRequest(db: Db): Promise<RuleValues> {
  const values = await liveRules(db);
  applyRulesToTexts(values);
  return values;
}
