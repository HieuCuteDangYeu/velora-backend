export interface AccountDataPurgeOutcome {
  /** Services that confirmed the erase, with what each removed. */
  purged: Record<string, Record<string, number>>;
  /** Services that did not confirm, with the reason. */
  failed: Record<string, string>;
}

/** Asks every other service that stores user data to erase one user's data. */
export interface IAccountDataPurgeService {
  purge(userId: string): Promise<AccountDataPurgeOutcome>;
}
