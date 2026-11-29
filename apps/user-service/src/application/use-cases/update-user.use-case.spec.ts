import { UpdateUserUseCase } from './update-user.use-case';

describe('UpdateUserUseCase auth cache eviction', () => {
  it('evicts the cached auth user after a profile update', async () => {
    const userRepository = {
      isUsernameAvailable: jest.fn().mockResolvedValue(true),
      update: jest.fn().mockResolvedValue({
        id: 'u1',
        email: 'u1@example.com',
        fullName: 'New Name',
        username: null,
        picture: null,
        createdAt: new Date(),
      }),
    };
    const authService = {
      invalidateCachedUser: jest.fn().mockResolvedValue(undefined),
    };
    const useCase = new UpdateUserUseCase(
      userRepository as never,
      authService as never,
    );

    await useCase.execute({ id: 'u1', data: { fullName: 'New Name' } });

    expect(authService.invalidateCachedUser).toHaveBeenCalledWith('u1');
  });

  it('does not evict when the update fails', async () => {
    const authService = { invalidateCachedUser: jest.fn() };
    const useCase = new UpdateUserUseCase(
      { update: jest.fn().mockRejectedValue(new Error('db down')) } as never,
      authService as never,
    );

    await expect(
      useCase.execute({ id: 'u1', data: { fullName: 'X' } }),
    ).rejects.toThrow('db down');
    expect(authService.invalidateCachedUser).not.toHaveBeenCalled();
  });
});
