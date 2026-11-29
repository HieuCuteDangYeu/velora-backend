import type { PurgeAccountDataResult } from '@common/user/interfaces/purge-account-data.types';

/** Everything notification-service stores about one user. */
export abstract class IAccountDataRepository {
  /** Deletes it in one transaction. Safe to repeat. */
  abstract purgeUser(userId: string): Promise<PurgeAccountDataResult>;
}
