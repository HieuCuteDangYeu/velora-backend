import { RpcException } from '@nestjs/microservices';

import { AccountDataController } from './account-data.controller';

describe('AccountDataController', () => {
  const setup = () => {
    const channel = { ack: jest.fn(), nack: jest.fn() };
    const message = { content: Buffer.from('{}') };
    const context = {
      getChannelRef: () => channel,
      getMessage: () => message,
    };
    const useCase = {
      execute: jest
        .fn()
        .mockResolvedValue({ pushTokens: 2, notificationJobs: 3 }),
    };
    const controller = new AccountDataController(useCase as never);
    return { channel, message, context, useCase, controller };
  };

  it('purges the given user and acks the message', async () => {
    const { channel, message, context, useCase, controller } = setup();

    await expect(
      controller.purge({ userId: 'user-1' }, context as never),
    ).resolves.toEqual({ pushTokens: 2, notificationJobs: 3 });
    expect(useCase.execute).toHaveBeenCalledWith('user-1');
    expect(channel.ack).toHaveBeenCalledWith(message);
  });

  it('acks a failed purge too, so the queue keeps moving and the caller retries', async () => {
    const { channel, message, context, useCase, controller } = setup();
    useCase.execute.mockRejectedValue(new Error('db down'));

    await expect(
      controller.purge({ userId: 'user-1' }, context as never),
    ).rejects.toThrow('db down');
    expect(channel.ack).toHaveBeenCalledWith(message);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it.each([undefined, {}, { userId: '' }, { userId: 42 }])(
    'rejects %p without touching data and drops the message',
    async (payload) => {
      const { channel, message, context, useCase, controller } = setup();

      await expect(
        controller.purge(payload, context as never),
      ).rejects.toBeInstanceOf(RpcException);
      expect(useCase.execute).not.toHaveBeenCalled();
      expect(channel.nack).toHaveBeenCalledWith(message, false, false);
      expect(channel.ack).not.toHaveBeenCalled();
    },
  );
});
