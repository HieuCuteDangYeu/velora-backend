import { PurgeAccountContentUseCase } from './purge-account-content.use-case';

describe('PurgeAccountContentUseCase', () => {
  const setup = () => {
    const accountContent = {
      listReelIds: jest.fn().mockResolvedValue(['reel-1', 'reel-2']),
      listSeriesIds: jest.fn().mockResolvedValue(['series-1']),
      listLiveComments: jest
        .fn()
        .mockResolvedValue([{ id: 'comment-1', reelId: 'other-reel' }]),
      deleteViewHistory: jest.fn().mockResolvedValue(7),
    };
    const contentRepository = {
      deleteReelSeries: jest.fn().mockResolvedValue(true),
    };
    const comments = { delete: jest.fn().mockResolvedValue(true) };
    const deleteReel = { execute: jest.fn().mockResolvedValue(true) };
    const useCase = new PurgeAccountContentUseCase(
      accountContent,
      contentRepository as never,
      comments as never,
      deleteReel as never,
    );
    return { accountContent, contentRepository, comments, deleteReel, useCase };
  };

  it('deletes reels, series, comments and watch history as the owner', async () => {
    const { contentRepository, comments, deleteReel, useCase } = setup();

    await expect(useCase.execute('user-1')).resolves.toEqual({
      reels: 2,
      series: 1,
      comments: 1,
      viewHistory: 7,
    });
    expect(deleteReel.execute).toHaveBeenCalledWith('reel-1', 'user-1');
    expect(deleteReel.execute).toHaveBeenCalledWith('reel-2', 'user-1');
    expect(contentRepository.deleteReelSeries).toHaveBeenCalledWith(
      'series-1',
      'user-1',
    );
    expect(comments.delete).toHaveBeenCalledWith({
      id: 'comment-1',
      reelId: 'other-reel',
      actorId: 'user-1',
      ownerId: 'user-1',
    });
  });

  it('is a no-op for a user with nothing left, so a retry is safe', async () => {
    const { accountContent, deleteReel, comments, useCase } = setup();
    accountContent.listReelIds.mockResolvedValue([]);
    accountContent.listSeriesIds.mockResolvedValue([]);
    accountContent.listLiveComments.mockResolvedValue([]);
    accountContent.deleteViewHistory.mockResolvedValue(0);

    await expect(useCase.execute('user-1')).resolves.toEqual({
      reels: 0,
      series: 0,
      comments: 0,
      viewHistory: 0,
    });
    expect(deleteReel.execute).not.toHaveBeenCalled();
    expect(comments.delete).not.toHaveBeenCalled();
  });

  it('stops on a failure so the caller retries the whole purge', async () => {
    const { deleteReel, accountContent, useCase } = setup();
    deleteReel.execute.mockRejectedValueOnce(new Error('serialization'));

    await expect(useCase.execute('user-1')).rejects.toThrow('serialization');
    expect(accountContent.deleteViewHistory).not.toHaveBeenCalled();
  });
});
