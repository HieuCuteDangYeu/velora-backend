import type { IAccountContentRepository } from '@content/domain/interfaces/account-content.repository.interface';
import { PrismaService } from '@content/infrastructure/prisma/prisma.service';
import { Injectable } from '@nestjs/common';

@Injectable()
export class AccountContentRepository implements IAccountContentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listReelIds(userId: string): Promise<string[]> {
    const reels = await this.prisma.reel.findMany({
      where: { userId },
      select: { id: true },
    });
    return reels.map((reel) => reel.id);
  }

  async listSeriesIds(ownerId: string): Promise<string[]> {
    const series = await this.prisma.reelSeries.findMany({
      where: { ownerId },
      select: { id: true },
    });
    return series.map((item) => item.id);
  }

  listLiveComments(
    authorId: string,
  ): Promise<Array<{ id: string; reelId: string }>> {
    return this.prisma.reelComment.findMany({
      where: { authorId, deletedAt: null },
      select: { id: true, reelId: true },
    });
  }

  async deleteViewHistory(userId: string): Promise<number> {
    const results = await this.prisma.$transaction([
      this.prisma.reelViewEvent.deleteMany({ where: { userId } }),
      this.prisma.reelViewSession.deleteMany({ where: { userId } }),
      this.prisma.reelRerankExposure.deleteMany({ where: { userId } }),
    ]);
    return results.reduce((total, result) => total + result.count, 0);
  }
}
