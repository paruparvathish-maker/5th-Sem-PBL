/**
 * One rule for whether a marks record is locked.
 *
 * Marks are finalized and locked by the faculty. An administrator unlock
 * records `unlockedAt` on the same record. That later unlock wins over the
 * lock, even when an older cached copy still carries `isLocked: true`.
 */

function time(value?: string): number {
  const t = value ? Date.parse(value) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

/** Drops stale lock fields when the record was unlocked after it was locked. */
export function normalizeEvaluationLock<T extends Record<string, any>>(record: T): T {
  if (!record || !record.isLocked) return record;
  const unlockedAt = time(record.unlockedAt);
  const lockedAt = time(record.lockedAt);
  if (unlockedAt > 0 && unlockedAt > lockedAt) {
    const { isLocked, lockedAt: _lockedAt, lockedBy, lockedByName, ...rest } = record as any;
    return rest as T;
  }
  return record;
}
