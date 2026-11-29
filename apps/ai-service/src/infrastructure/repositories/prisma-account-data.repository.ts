import type { IAccountDataRepository } from '@ai/domain/interfaces/account-data.repository.interface';
import { PrismaService } from '@ai/infrastructure/prisma/prisma.service';
import type { PurgeAccountDataResult } from '@common/user/interfaces/purge-account-data.types';
import { Injectable } from '@nestjs/common';

@Injectable()
export class PrismaAccountDataRepository implements IAccountDataRepository {
  constructor(private readonly prisma: PrismaService) {}

  async purgeUser(userId: string): Promise<PurgeAccountDataResult> {
    const [userMemories, conversationMemories] = await this.prisma.$transaction(
      [
        this.prisma.userMemory.deleteMany({ where: { userId } }),
        this.prisma.conversationMemory.deleteMany({ where: { userId } }),
      ],
    );
    return {
      userMemories: userMemories.count,
      conversationMemories: conversationMemories.count,
    };
  }
}
