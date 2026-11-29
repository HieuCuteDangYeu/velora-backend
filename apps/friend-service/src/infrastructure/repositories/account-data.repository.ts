import type { PurgeAccountDataResult } from '@common/user/interfaces/purge-account-data.types';
import type { IAccountDataRepository } from '@friend/domain/interfaces/account-data.repository.interface';
import { PrismaService } from '@friend/infrastructure/prisma/prisma.service';
import { Injectable } from '@nestjs/common';

@Injectable()
export class AccountDataRepository implements IAccountDataRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Friendships and requests in either direction, so the account leaves its
   * friends' lists, and blocks it placed or received, which protect no one now.
   */
  async purgeUser(userId: string): Promise<PurgeAccountDataResult> {
    const [friendships, blocks] = await this.prisma.$transaction([
      this.prisma.friendship.deleteMany({
        where: { OR: [{ userOneId: userId }, { userTwoId: userId }] },
      }),
      this.prisma.userBlock.deleteMany({
        where: { OR: [{ blockerId: userId }, { blockedUserId: userId }] },
      }),
    ]);
    return { friendships: friendships.count, blocks: blocks.count };
  }
}
