import type { PurgeAccountDataResult } from '@common/user/interfaces/purge-account-data.types';

/** Everything ai-service stores about one user. */
export interface IAccountDataRepository {
  /** Deletes it all in one transaction. Safe to repeat. */
  purgeUser(userId: string): Promise<PurgeAccountDataResult>;
}
