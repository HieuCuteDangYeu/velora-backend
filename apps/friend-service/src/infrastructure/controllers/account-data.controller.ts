import {
  isPurgeAccountDataPayload,
  PURGE_ACCOUNT_DATA_PATTERN,
} from '@common/user/interfaces/purge-account-data.types';
import { PurgeAccountDataUseCase } from '@friend/application/use-cases/purge-account-data.use-case';
import { Controller } from '@nestjs/common';
import { MessagePattern, Payload, RpcException } from '@nestjs/microservices';

@Controller()
export class AccountDataController {
  constructor(private readonly purgeAccountData: PurgeAccountDataUseCase) {}

  @MessagePattern(PURGE_ACCOUNT_DATA_PATTERN)
  async purge(@Payload() payload: unknown) {
    if (!isPurgeAccountDataPayload(payload)) {
      throw new RpcException({
        statusCode: 400,
        message: 'userId is required',
      });
    }
    return await this.purgeAccountData.execute(payload.userId);
  }
}
