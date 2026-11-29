import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PurgeDeletedAccountDataUseCase } from '../../application/use-cases/purge-deleted-account-data.use-case';

/** Retries the data purge of deleted accounts that some service has not confirmed yet. */
@Injectable()
export class DeletedAccountPurgeJob {
  private readonly logger = new Logger(DeletedAccountPurgeJob.name);

  constructor(private readonly purge: PurgeDeletedAccountDataUseCase) {}

  @Interval(5 * 60_000)
  async run(): Promise<void> {
    try {
      await this.purge.runPending();
    } catch (error) {
      this.logger.warn(
        `Deleted account purge skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
