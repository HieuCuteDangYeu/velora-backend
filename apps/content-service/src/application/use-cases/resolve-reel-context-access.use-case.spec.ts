import type { IContentRepository } from '@content/domain/interfaces/content.repository.interface';
import { ResolveReelContextAccessUseCase } from './resolve-reel-context-access.use-case';

describe('ResolveReelContextAccessUseCase', () => {
  const build = () => {
    const repository = {
      findAccessibleSharedReelIds: jest.fn().mockResolvedValue(['b', 'a']),
      findReelTitles: jest.fn().mockResolvedValue({ a: 'Docker', b: 'Pasta' }),
    };
    return {
      repository,
      useCase: new ResolveReelContextAccessUseCase(
        repository as unknown as IContentRepository,
      ),
    };
  };

  it('returns only the Reel ids, newest share first, by default', async () => {
    const { useCase, repository } = build();

    await expect(
      useCase.execute({ userId: 'u', conversationId: 'c' }),
    ).resolves.toEqual({ reelIds: ['b', 'a'] });
    expect(repository.findReelTitles).not.toHaveBeenCalled();
  });

  it('adds the titles when asked', async () => {
    const { useCase } = build();

    await expect(
      useCase.execute({
        userId: 'u',
        conversationId: 'c',
        includeTitles: true,
      }),
    ).resolves.toEqual({
      reelIds: ['b', 'a'],
      titles: { a: 'Docker', b: 'Pasta' },
    });
  });
});
