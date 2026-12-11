import { DispatchOutboxEventsUseCase } from '@content/application/use-cases/dispatch-outbox-events.use-case';
import type { IOutboxDispatchTrigger } from '@content/domain/interfaces/outbox-dispatch-trigger.interface';
import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const DEFAULT_SAFETY_SWEEP_MS = 60 * 60_000;
const MIN_SAFETY_SWEEP_MS = 10 * 60_000;
// Events can be created with a later nextAttemptAt (the evidence fallback waits 10 minutes). Nothing
// wakes the dispatcher when that time arrives, so it looks for due events on this interval. The
// claim query reads the (publishedAt, nextAttemptAt, createdAt) index, so an idle poll is cheap.
const DEFAULT_DUE_POLL_MS = 30_000;
const MIN_DUE_POLL_MS = 5_000;

@Injectable()
export class OutboxDispatcherService
  implements
    OnApplicationBootstrap,
    OnApplicationShutdown,
    IOutboxDispatchTrigger
{
  private readonly logger = new Logger(OutboxDispatcherService.name);
  private dispatching = false;
  private dispatchScheduled = false;
  private dispatchRequested = false;
  private dispatchTimer?: ReturnType<typeof setTimeout>;
  private safetySweepTimer?: ReturnType<typeof setInterval>;
  private duePollTimer?: ReturnType<typeof setInterval>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryDueAt?: number;

  constructor(
    private readonly configService: ConfigService,
    private readonly dispatchOutboxEventsUseCase: DispatchOutboxEventsUseCase,
  ) {}

  onApplicationBootstrap(): void {
    this.scheduleSafetySweep();
    this.scheduleDuePoll();
    this.requestDispatch('startup');
  }

  onApplicationShutdown(): void {
    if (this.dispatchTimer) {
      clearTimeout(this.dispatchTimer);
      this.dispatchTimer = undefined;
      this.dispatchScheduled = false;
    }

    if (this.safetySweepTimer) {
      clearInterval(this.safetySweepTimer);
      this.safetySweepTimer = undefined;
    }

    if (this.duePollTimer) {
      clearInterval(this.duePollTimer);
      this.duePollTimer = undefined;
    }

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.retryDueAt = undefined;
    }
  }

  trigger(): void {
    this.requestDispatch('outbox-created');
  }

  requestDispatch(reason: string): void {
    if (this.dispatching) {
      this.dispatchRequested = true;
      return;
    }

    if (this.dispatchScheduled) {
      this.dispatchRequested = true;
      return;
    }

    this.dispatchScheduled = true;
    this.dispatchTimer = setTimeout(() => {
      this.dispatchTimer = undefined;
      this.dispatchScheduled = false;
      void this.dispatch(reason);
    }, 0);
  }

  private async dispatch(reason: string): Promise<void> {
    if (this.dispatching) {
      this.dispatchRequested = true;
      return;
    }

    this.dispatching = true;
    const batchSize = this.getPositiveInteger('OUTBOX_DISPATCH_BATCH_SIZE', 25);
    const startedAt = Date.now();

    this.logger.debug(`Outbox dispatch started reason=${reason}`);

    try {
      const result = await this.dispatchOutboxEventsUseCase.execute({
        batchSize,
        staleClaimMs: this.getPositiveInteger('OUTBOX_CLAIM_STALE_MS', 60_000),
      });

      if (result.claimed > 0) {
        this.logger.log(
          `Outbox dispatch reason=${reason} claimed=${result.claimed} published=${result.published} failed=${result.failed}`,
        );
      }

      if (result.claimed >= batchSize) {
        this.dispatchRequested = true;
      }

      if (result.nextRetryDelayMs !== undefined) {
        this.scheduleRetry(result.nextRetryDelayMs);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Outbox dispatch cycle failed: ${message}`);
      this.scheduleRetry(60_000);
    } finally {
      this.dispatching = false;
      this.logger.debug(
        `Outbox dispatch ended reason=${reason} durationMs=${Date.now() - startedAt}`,
      );

      if (this.dispatchRequested) {
        this.dispatchRequested = false;
        void this.dispatch('follow-up');
      }
    }
  }

  private scheduleSafetySweep(): void {
    const intervalMs = this.getSafetySweepMs();

    this.safetySweepTimer = setInterval(() => {
      void this.dispatch('safety-sweep');
    }, intervalMs);

    this.logger.log(`Outbox safety sweep interval=${intervalMs}ms`);
  }

  private scheduleDuePoll(): void {
    const intervalMs = this.getDuePollMs();

    this.duePollTimer = setInterval(() => {
      // A dispatch that is running or queued already looks at everything that is due.
      if (!this.dispatching && !this.dispatchScheduled) {
        void this.dispatch('due-poll');
      }
    }, intervalMs);

    this.logger.log(`Outbox due-time poll interval=${intervalMs}ms`);
  }

  private scheduleRetry(delayMs: number): void {
    const normalizedDelayMs = Math.max(1000, Math.floor(delayMs));
    const dueAt = Date.now() + normalizedDelayMs;

    if (
      this.retryTimer &&
      this.retryDueAt !== undefined &&
      this.retryDueAt <= dueAt
    ) {
      return;
    }

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
    }

    this.retryDueAt = dueAt;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.retryDueAt = undefined;
      void this.dispatch('retry');
    }, normalizedDelayMs);
  }

  private getSafetySweepMs(): number {
    const value = Number(
      this.configService.get<string>('OUTBOX_SAFETY_SWEEP_MS') ??
        DEFAULT_SAFETY_SWEEP_MS,
    );

    if (!Number.isInteger(value) || value < MIN_SAFETY_SWEEP_MS) {
      return DEFAULT_SAFETY_SWEEP_MS;
    }

    return value;
  }

  private getDuePollMs(): number {
    const value = Number(
      this.configService.get<string>('OUTBOX_DUE_POLL_MS') ??
        DEFAULT_DUE_POLL_MS,
    );

    if (!Number.isInteger(value) || value < MIN_DUE_POLL_MS) {
      return DEFAULT_DUE_POLL_MS;
    }

    return value;
  }

  private getPositiveInteger(key: string, fallback: number): number {
    const value = Number(this.configService.get<string>(key) ?? fallback);

    return Number.isInteger(value) && value > 0 ? value : fallback;
  }
}
