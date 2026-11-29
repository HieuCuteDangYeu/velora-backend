import { RpcException } from '@nestjs/microservices';
import { AccountDataController } from './account-data.controller';

describe('AccountDataController', () => {
  it('purges the given user', async () => {
    const useCase = {
      execute: jest.fn().mockResolvedValue({ friendships: 3, blocks: 1 }),
    };
    const controller = new AccountDataController(useCase as never);

    await expect(controller.purge({ userId: 'user-1' })).resolves.toEqual({
      friendships: 3,
      blocks: 1,
    });
    expect(useCase.execute).toHaveBeenCalledWith('user-1');
  });

  it.each([undefined, {}, { userId: ' ' }])(
    'rejects %p without touching data',
    async (payload) => {
      const useCase = { execute: jest.fn() };
      const controller = new AccountDataController(useCase as never);

      await expect(controller.purge(payload)).rejects.toBeInstanceOf(
        RpcException,
      );
      expect(useCase.execute).not.toHaveBeenCalled();
    },
  );
});
