/** Lookups for erasing a deleted account's content. */
export interface IAccountContentRepository {
  listReelIds(userId: string): Promise<string[]>;
  listSeriesIds(ownerId: string): Promise<string[]>;
  /** Comments the user wrote that are not deleted yet. */
  listLiveComments(
    authorId: string,
  ): Promise<Array<{ id: string; reelId: string }>>;
  /** Watch events, sessions and recommendation exposures of the user. */
  deleteViewHistory(userId: string): Promise<number>;
}
