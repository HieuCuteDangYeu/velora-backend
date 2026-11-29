import {
  isPurgeAccountDataPayload,
  PURGE_ACCOUNT_DATA_PATTERN,
} from '@common/user/interfaces/purge-account-data.types';
import { Controller } from '@nestjs/common';
import {
  Ctx,
  MessagePattern,
  Payload,
  RmqContext,
  RpcException,
} from '@nestjs/microservices';
import type { Channel, Message } from 'amqplib';

import { PurgeAccountDataUseCase } from '../../application/use-cases/purge-account-data.use-case';

/**
 * notification_queue runs with manual acks and a prefetch of 1: an unacked
 * message stops the whole queue, call notifications included. Every purge
 * request is therefore acked whatever happens; user-service retries a failure.
 */
@Controller()
export class AccountDataController {
  constructor(private readonly purgeAccountData: PurgeAccountDataUseCase) {}

  @MessagePattern(PURGE_ACCOUNT_DATA_PATTERN)
  async purge(@Payload() payload: unknown, @Ctx() context: RmqContext) {
    const channel = context.getChannelRef() as Channel;
    const message = context.getMessage() as Message;

    if (!isPurgeAccountDataPayload(payload)) {
      channel.nack(message, false, false);
      throw new RpcException({
        statusCode: 400,
        message: 'userId is required',
      });
    }

    try {
      return await this.purgeAccountData.execute(payload.userId);
    } finally {
      channel.ack(message);
    }
  }
}
