import type { IAccountDataRepository } from '@ai/domain/interfaces/account-data.repository.interface';
import type { PurgeAccountDataResult } from '@common/user/interfaces/purge-account-data.types';
import { Inject, Injectable } from '@nestjs/common';

/** A deleted account's remembered facts and conversation summaries. */
@Injectable()
export class PurgeAccountDataUseCase {
  constructor(
    @Inject('IAccountDataRepository')
    private readonly repository: IAccountDataRepository,
  ) {}

  execute(userId: string): Promise<PurgeAccountDataResult> {
    return this.repository.purgeUser(userId);
  }
}
