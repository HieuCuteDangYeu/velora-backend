import { PurgeAccountContentUseCase } from '@content/application/use-cases/purge-account-content.use-case';
import {
  isPurgeAccountDataPayload,
  PURGE_ACCOUNT_DATA_PATTERN,
} from '@common/user/interfaces/purge-account-data.types';
import { Controller } from '@nestjs/common';
import { MessagePattern, Payload, RpcException } from '@nestjs/microservices';

@Controller()
export class AccountDataController {
  constructor(
    private readonly purgeAccountContent: PurgeAccountContentUseCase,
  ) {}

  @MessagePattern(PURGE_ACCOUNT_DATA_PATTERN)
  async purge(@Payload() payload: unknown) {
    if (!isPurgeAccountDataPayload(payload)) {
      throw new RpcException({
        statusCode: 400,
        message: 'userId is required',
      });
    }
    return await this.purgeAccountContent.execute(payload.userId);
  }
}
