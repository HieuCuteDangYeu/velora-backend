import {
  PURGE_ACCOUNT_DATA_PATTERN,
  type PurgeAccountDataResult,
} from '@common/user/interfaces/purge-account-data.types';
import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom, timeout } from 'rxjs';
import type {
  AccountDataPurgeOutcome,
  IAccountDataPurgeService,
} from '../../domain/interfaces/account-data-purge.service.interface';

/** Deleting many reels with their files can take a while. */
const PURGE_TIMEOUT_MS = 120_000;

@Injectable()
export class AccountDataPurgeAdapter implements IAccountDataPurgeService {
  private readonly targets: Record<string, ClientProxy>;

  constructor(
    @Inject('CONTENT_SERVICE_RMQ') content: ClientProxy,
    @Inject('AI_SERVICE_RMQ') ai: ClientProxy,
    @Inject('NOTIFICATION_SERVICE_RMQ') notification: ClientProxy,
    @Inject('FRIEND_SERVICE_RMQ') friend: ClientProxy,
  ) {
    this.targets = { content, ai, notification, friend };
  }

  async purge(userId: string): Promise<AccountDataPurgeOutcome> {
    const names = Object.keys(this.targets);
    const results = await Promise.allSettled(
      names.map((name) =>
        lastValueFrom(
          this.targets[name]
            .send<PurgeAccountDataResult>(PURGE_ACCOUNT_DATA_PATTERN, {
              userId,
            })
            .pipe(timeout(PURGE_TIMEOUT_MS)),
        ),
      ),
    );

    const outcome: AccountDataPurgeOutcome = { purged: {}, failed: {} };
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        outcome.purged[names[index]] = result.value ?? {};
      } else {
        outcome.failed[names[index]] = describe(result.reason);
      }
    });
    return outcome;
  }
}

function describe(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  if (typeof reason === 'object' && reason !== null && 'message' in reason) {
    return String(reason.message);
  }
  return String(reason);
}
