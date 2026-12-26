import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * An evaluation turn answered the way the service answered before the v4 changes: each change is switched off for this
 * turn only, so old and new can be measured on one running service. It can only restore the older behaviour, and it is
 * honoured only when AI_EVAL_OVERRIDES_ENABLED=true and the sender is listed in AI_EVAL_OVERRIDE_USER_IDS.
 */
const storage = new AsyncLocalStorage<true>();

export function runAsBaselineTurn<T>(work: () => Promise<T>): Promise<T> {
  return storage.run(true, work);
}

export function isBaselineTurn(): boolean {
  return storage.getStore() === true;
}

export function baselineTurnAllowed(
  read: (key: string) => string | undefined,
  userId: string,
): boolean {
  if (read('AI_EVAL_OVERRIDES_ENABLED') !== 'true') return false;
  return (read('AI_EVAL_OVERRIDE_USER_IDS') ?? '')
    .split(',')
    .map((id) => id.trim())
    .includes(userId);
}
