import type { IAccountContentRepository } from '@content/domain/interfaces/account-content.repository.interface';
import type { IContentRepository } from '@content/domain/interfaces/content.repository.interface';
import type { IReelCommentRepository } from '@content/domain/interfaces/reel-comment.repository.interface';
import type { PurgeAccountDataResult } from '@common/user/interfaces/purge-account-data.types';
import { Inject, Injectable } from '@nestjs/common';
import { DeleteReelUseCase } from './delete-reel.use-case';

/**
 * Erases a deleted account's content the same way the user would one item at
 * a time: reels (with their files, shares and the comments under them),
 * series, and comments on other people's reels (soft-deleted, so replies keep
 * their thread). Then their watch history. Safe to repeat after a failure.
 */
@Injectable()
export class PurgeAccountContentUseCase {
  constructor(
    @Inject('IAccountContentRepository')
    private readonly accountContent: IAccountContentRepository,
    @Inject('IContentRepository')
    private readonly contentRepository: IContentRepository,
    @Inject('IReelCommentRepository')
    private readonly comments: IReelCommentRepository,
    private readonly deleteReel: DeleteReelUseCase,
  ) {}

  async execute(userId: string): Promise<PurgeAccountDataResult> {
    let reels = 0;
    for (const reelId of await this.accountContent.listReelIds(userId)) {
      if (await this.deleteReel.execute(reelId, userId)) reels += 1;
    }

    let series = 0;
    for (const seriesId of await this.accountContent.listSeriesIds(userId)) {
      if (await this.contentRepository.deleteReelSeries(seriesId, userId)) {
        series += 1;
      }
    }

    let comments = 0;
    for (const comment of await this.accountContent.listLiveComments(userId)) {
      const deleted = await this.comments.delete({
        id: comment.id,
        reelId: comment.reelId,
        actorId: userId,
        ownerId: userId,
      });
      if (deleted) comments += 1;
    }

    const viewHistory = await this.accountContent.deleteViewHistory(userId);

    return { reels, series, comments, viewHistory };
  }
}
