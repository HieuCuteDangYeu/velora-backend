import type { PurgeAccountDataResult } from '@common/user/interfaces/purge-account-data.types';
import { Injectable } from '@nestjs/common';

import { IAccountDataRepository } from '../../domain/interfaces/account-data.repository.interface';

/** A deleted account stops receiving pushes and its notification history goes. */
@Injectable()
export class PurgeAccountDataUseCase {
  constructor(private readonly repository: IAccountDataRepository) {}

  execute(userId: string): Promise<PurgeAccountDataResult> {
    return this.repository.purgeUser(userId);
  }
}
