import { PurgeDeletedAccountDataUseCase } from './purge-deleted-account-data.use-case';

describe('PurgeDeletedAccountDataUseCase', () => {
  const setup = () => {
    const repository = {
      findAccountsAwaitingDataPurge: jest.fn().mockResolvedValue([]),
      markAccountDataPurged: jest.fn().mockResolvedValue(undefined),
    };
    const purgeService = {
      purge: jest.fn().mockResolvedValue({
        purged: { content: { reels: 2 }, ai: {}, notification: {} },
        failed: {},
      }),
    };
    const useCase = new PurgeDeletedAccountDataUseCase(
      repository as never,
      purgeService,
    );
    return { repository, purgeService, useCase };
  };

  it('marks the account done once every service confirmed', async () => {
    const { repository, purgeService, useCase } = setup();

    await expect(useCase.purgeAccount('user-1')).resolves.toBe(true);
    expect(purgeService.purge).toHaveBeenCalledWith('user-1');
    expect(repository.markAccountDataPurged).toHaveBeenCalledWith('user-1');
  });

  it('leaves the account pending when any service failed, so it is retried', async () => {
    const { repository, purgeService, useCase } = setup();
    purgeService.purge.mockResolvedValue({
      purged: { content: {}, notification: {} },
      failed: { ai: 'timeout' },
    });

    await expect(useCase.purgeAccount('user-1')).resolves.toBe(false);
    expect(repository.markAccountDataPurged).not.toHaveBeenCalled();
  });

  it('purges every pending account and counts the finished ones', async () => {
    const { repository, purgeService, useCase } = setup();
    repository.findAccountsAwaitingDataPurge.mockResolvedValue(['a', 'b']);
    purgeService.purge
      .mockResolvedValueOnce({ purged: {}, failed: {} })
      .mockResolvedValueOnce({ purged: {}, failed: { ai: 'down' } });

    await expect(useCase.runPending()).resolves.toBe(1);
    expect(repository.markAccountDataPurged).toHaveBeenCalledTimes(1);
    expect(repository.markAccountDataPurged).toHaveBeenCalledWith('a');
  });

  it('shares one pass between overlapping runs', async () => {
    const { repository, useCase } = setup();

    await Promise.all([useCase.runPending(), useCase.runPending()]);
    expect(repository.findAccountsAwaitingDataPurge).toHaveBeenCalledTimes(1);
  });
});
