import { Reel } from '@content/domain/entities/reel.entity';
import type {
  IContentRepository,
  ReelListQuery,
} from '@content/domain/interfaces/content.repository.interface';
import type { IFriendContentAccessService } from '@content/domain/interfaces/friend-content-access.service.interface';
import { Inject, Injectable } from '@nestjs/common';

@Injectable()
export class ListReelsUseCase {
  constructor(
    @Inject('IContentRepository')
    private readonly repository: IContentRepository,
    @Inject('IFriendContentAccessService')
    private readonly friendContentAccessService: IFriendContentAccessService,
  ) {}

  async execute(
    query: ReelListQuery,
    isAdmin = false,
  ): Promise<{
    items: Reel[];
    nextCursor: { createdAt: Date; id: string } | null;
  }> {
    if (isAdmin) {
      return this.repository.listReels(query);
    }

    const visibility = query.visibility ?? 'public';
    // Without an owner, anything that is not public means the viewer's own reels.
    const userId =
      query.userId ?? (visibility === 'public' ? undefined : query.viewerId);

    if (visibility !== 'public' && !userId) {
      return { items: [], nextCursor: null };
    }

    // The same rule as opening one reel: friendship for friends-only, and no blocks.
    if (
      userId &&
      userId !== query.viewerId &&
      !(
        query.viewerId &&
        (await this.friendContentAccessService.canView({
          viewerId: query.viewerId,
          ownerId: userId,
          visibility,
        }))
      )
    ) {
      return { items: [], nextCursor: null };
    }

    return this.repository.listReels({ ...query, visibility, userId });
  }
}
