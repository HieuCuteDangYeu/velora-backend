import { Inject, Injectable, Logger } from '@nestjs/common';
import type { IAccountDataPurgeService } from '../../domain/interfaces/account-data-purge.service.interface';
import type { IUserRepository } from '../../domain/interfaces/user.repository.interface';

const BATCH_SIZE = 20;

/**
 * Erases a deleted account's data in the other services. The account is only
 * marked done when every service confirmed, so a service that is down or
 * fails is asked again on the next run; every handler is idempotent.
 */
@Injectable()
export class PurgeDeletedAccountDataUseCase {
  private readonly logger = new Logger(PurgeDeletedAccountDataUseCase.name);
  private running: Promise<number> | null = null;

  constructor(
    @Inject('IUserRepository') private readonly userRepository: IUserRepository,
    @Inject('IAccountDataPurgeService')
    private readonly purgeService: IAccountDataPurgeService,
  ) {}

  /** Returns true when every service confirmed. */
  async purgeAccount(userId: string): Promise<boolean> {
    const { purged, failed } = await this.purgeService.purge(userId);
    const failedServices = Object.keys(failed);

    if (failedServices.length > 0) {
      this.logger.warn(
        `Account ${userId} data purge incomplete, will retry: ${failedServices
          .map((name) => `${name} (${failed[name]})`)
          .join(', ')}`,
      );
      return false;
    }

    await this.userRepository.markAccountDataPurged(userId);
    this.logger.log(`Account ${userId} data purged: ${JSON.stringify(purged)}`);
    return true;
  }

  /** One pass over pending accounts. Concurrent calls share the pass in progress. */
  runPending(): Promise<number> {
    this.running ??= this.purgePending().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async purgePending(): Promise<number> {
    const userIds =
      await this.userRepository.findAccountsAwaitingDataPurge(BATCH_SIZE);
    let completed = 0;
    for (const userId of userIds) {
      if (await this.purgeAccount(userId)) completed += 1;
    }
    return completed;
  }
}
