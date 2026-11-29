import { InvalidAvatarFileError } from '@user/domain/errors/invalid-avatar-file.error';
import { UpdateUserAvatarUseCase } from './update-user-avatar.use-case';

describe('UpdateUserAvatarUseCase', () => {
  const avatarKey = 'avatars/u1/a.jpeg';
  const setup = (fileExists = true) => {
    const userRepository = {
      findById: jest.fn().mockResolvedValue({ id: 'u1' }),
      update: jest.fn().mockResolvedValue({
        id: 'u1',
        email: 'u1@example.com',
        picture: `https://cdn.example.com/${avatarKey}`,
      }),
    };
    const storageService = {
      checkFileExists: jest.fn().mockResolvedValue(fileExists),
    };
    const metrics = { recordStorage: jest.fn() };
    const authService = {
      invalidateCachedUser: jest.fn().mockResolvedValue(undefined),
    };
    const useCase = new UpdateUserAvatarUseCase(
      userRepository as never,
      storageService,
      metrics as never,
      authService as never,
    );
    return { useCase, userRepository, authService };
  };

  it('evicts the cached auth user after saving so /auth/me returns the new avatar', async () => {
    const { useCase, userRepository, authService } = setup();
    await useCase.execute('u1', { avatarKey });
    expect(userRepository.update).toHaveBeenCalledWith('u1', {
      picture: avatarKey,
    });
    expect(authService.invalidateCachedUser).toHaveBeenCalledWith('u1');
    expect(userRepository.update.mock.invocationCallOrder[0]).toBeLessThan(
      authService.invalidateCachedUser.mock.invocationCallOrder[0],
    );
  });

  it('does not evict when the avatar is rejected', async () => {
    const { useCase, authService } = setup(false);
    await expect(useCase.execute('u1', { avatarKey })).rejects.toBeInstanceOf(
      InvalidAvatarFileError,
    );
    expect(authService.invalidateCachedUser).not.toHaveBeenCalled();
  });
});
