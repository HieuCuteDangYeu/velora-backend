import type { PurgeAccountDataResult } from '@common/user/interfaces/purge-account-data.types';
import type { IAccountDataRepository } from '@friend/domain/interfaces/account-data.repository.interface';
import { Inject, Injectable } from '@nestjs/common';

/** A deleted account disappears from friend lists, requests and blocks. */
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
