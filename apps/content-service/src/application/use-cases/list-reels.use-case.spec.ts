import { ListReelsQuerySchema } from '@common/content/dtos/list-reels.dto';
import { ListReelsUseCase } from './list-reels.use-case';

describe('ListReelsUseCase', () => {
  const page = { items: [], nextCursor: null };
  const setup = (allowed: boolean) => {
    const repository = { listReels: jest.fn().mockResolvedValue(page) };
    const access = { canView: jest.fn().mockResolvedValue(allowed) };
    const useCase = new ListReelsUseCase(repository as never, access as never);
    return { repository, access, useCase };
  };

  it('does not list friends-only reels for someone who is not a friend', async () => {
    const { repository, access, useCase } = setup(false);

    await useCase.execute({
      viewerId: 'viewer',
      userId: 'owner',
      visibility: 'friends',
    });

    expect(access.canView).toHaveBeenCalledWith({
      viewerId: 'viewer',
      ownerId: 'owner',
      visibility: 'friends',
    });
    expect(repository.listReels).not.toHaveBeenCalled();
  });

  it('lists only the viewer own reels when a non-public list has no owner', async () => {
    const { repository, useCase } = setup(false);

    await useCase.execute({ viewerId: 'viewer', visibility: 'friends' });

    expect(repository.listReels).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'viewer', visibility: 'friends' }),
    );
  });

  it('lists a friend reels when access is allowed', async () => {
    const { repository, useCase } = setup(true);

    await useCase.execute({
      viewerId: 'viewer',
      userId: 'owner',
      visibility: 'friends',
    });

    expect(repository.listReels).toHaveBeenCalledTimes(1);
  });

  it('leaves the public feed and an administrator unrestricted', async () => {
    const { repository, access, useCase } = setup(false);

    await useCase.execute({ viewerId: 'viewer', visibility: 'public' });
    await useCase.execute(
      { viewerId: 'admin', userId: 'owner', visibility: 'friends' },
      true,
    );

    expect(access.canView).not.toHaveBeenCalled();
    expect(repository.listReels).toHaveBeenCalledTimes(2);
  });
});

describe('ListReelsQuerySchema', () => {
  it('accepts friends so a creator can list their friends-only reels', () => {
    expect(ListReelsQuerySchema.parse({ visibility: 'friends' })).toMatchObject(
      { visibility: 'friends' },
    );
  });
});
