import type { PurgeAccountDataResult } from '@common/user/interfaces/purge-account-data.types';
import { Injectable } from '@nestjs/common';

import { IAccountDataRepository } from '../../domain/interfaces/account-data.repository.interface';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class PrismaAccountDataRepository implements IAccountDataRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Push tokens, plus notifications sent to or about the user (their titles and
   * bodies carry names and message text). A job a worker is sending right now
   * is left alone: its markSent/markFailed update would fail on a missing row.
   */
  async purgeUser(userId: string): Promise<PurgeAccountDataResult> {
    const [pushTokens, notificationJobs] = await this.prisma.$transaction([
      this.prisma.pushToken.deleteMany({ where: { userId } }),
      this.prisma.notificationJob.deleteMany({
        where: {
          OR: [{ recipientUserId: userId }, { actorUserId: userId }],
          status: { not: 'processing' },
        },
      }),
    ]);
    return {
      pushTokens: pushTokens.count,
      notificationJobs: notificationJobs.count,
    };
  }
}
