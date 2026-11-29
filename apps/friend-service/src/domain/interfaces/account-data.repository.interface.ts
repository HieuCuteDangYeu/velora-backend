import type { PurgeAccountDataResult } from '@common/user/interfaces/purge-account-data.types';

/** Everything friend-service stores about one user. */
export interface IAccountDataRepository {
  /** Deletes it in one transaction. Safe to repeat. */
  purgeUser(userId: string): Promise<PurgeAccountDataResult>;
}
