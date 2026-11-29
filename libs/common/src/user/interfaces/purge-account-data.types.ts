/**
 * Sent by user-service, as an RPC, to every service that keeps data about a
 * user, after that user deleted their account. Each handler must be
 * idempotent: user-service repeats the call until every service has answered.
 */
export const PURGE_ACCOUNT_DATA_PATTERN = 'user.purge_account_data';

export interface PurgeAccountDataPayload {
  userId: string;
}

/** Row counts removed by one service, for logs. */
export type PurgeAccountDataResult = Record<string, number>;

export function isPurgeAccountDataPayload(
  value: unknown,
): value is PurgeAccountDataPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { userId?: unknown }).userId === 'string' &&
    (value as { userId: string }).userId.trim() !== ''
  );
}
