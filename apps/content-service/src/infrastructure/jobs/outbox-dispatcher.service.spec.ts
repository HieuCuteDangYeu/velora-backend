import { REEL_HLS_CACHE_EVENT_TYPE } from '@common/content/reel-hls-replacement';
import { DispatchOutboxEventsUseCase } from '@content/application/use-cases/dispatch-outbox-events.use-case';
import { ConfigService } from '@nestjs/config';
import { OutboxDispatcherService } from './outbox-dispatcher.service';

describe('OutboxDispatcherService', () => {
  const createService = (input?: {
    config?: Record<string, string>;
    results?: Array<{
      claimed: number;
      published: number;
      failed: number;
      nextRetryDelayMs?: number;
    }>;
  }) => {
    const config = input?.config ?? {};
    const configService = {
      get: jest.fn((key: string) => config[key]),
    } as unknown as ConfigService;
    const execute = jest.fn();

    for (const result of input?.results ?? [
      { claimed: 0, published: 0, failed: 0 },
    ]) {
      execute.mockResolvedValueOnce(result);
    }

    execute.mockResolvedValue({ claimed: 0, published: 0, failed: 0 });

    const service = new OutboxDispatcherService(configService, {
      execute,
    } as unknown as DispatchOutboxEventsUseCase);

    return { service, execute };
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('does not poll Postgres every second; it looks for due events every 30 seconds and sweeps hourly', async () => {
    const { service, execute } = createService();

    service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(29_999);
    expect(execute).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(execute).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(60 * 60_000);
    // 120 due polls in the hour plus the hourly sweep landing on the same tick as one of them
    expect(execute.mock.calls.length).toBeGreaterThanOrEqual(122);
    expect(execute.mock.calls.length).toBeLessThanOrEqual(123);

    service.onApplicationShutdown();
  });

  it('takes the due-time poll interval from OUTBOX_DUE_POLL_MS and ignores values below five seconds', async () => {
    const custom = createService({ config: { OUTBOX_DUE_POLL_MS: '10000' } });
    custom.service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(custom.execute).toHaveBeenCalledTimes(2);
    custom.service.onApplicationShutdown();

    const tooSmall = createService({ config: { OUTBOX_DUE_POLL_MS: '1000' } });
    tooSmall.service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(29_999);
    expect(tooSmall.execute).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(tooSmall.execute).toHaveBeenCalledTimes(2);
    tooSmall.service.onApplicationShutdown();
  });

  it('stops polling on shutdown', async () => {
    const { service, execute } = createService();

    service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    service.onApplicationShutdown();
    await jest.advanceTimersByTimeAsync(5 * 60_000);

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('rejects safety sweep values below ten minutes', async () => {
    const { service, execute } = createService({
      // the due-time poll is pushed out of the window so only the sweep is observed
      config: {
        OUTBOX_SAFETY_SWEEP_MS: '1000',
        OUTBOX_DUE_POLL_MS: '86400000',
      },
    });

    service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(execute).toHaveBeenCalledTimes(1);

    service.onApplicationShutdown();
  });

  it('coalesces multiple outbox-created wake signals into an initial and follow-up dispatch', async () => {
    const { service, execute } = createService();

    service.trigger();
    service.trigger();
    service.trigger();

    await jest.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenCalledTimes(2);

    service.onApplicationShutdown();
  });

  it('runs a follow-up drain when a trigger arrives while a drain is scheduled', async () => {
    const { service, execute } = createService({
      results: [
        { claimed: 0, published: 0, failed: 0 },
        { claimed: 1, published: 1, failed: 0 },
      ],
    });

    service.trigger();
    service.trigger();

    await jest.advanceTimersByTimeAsync(0);

    expect(execute).toHaveBeenCalledTimes(2);
    service.onApplicationShutdown();
  });

  it('schedules a retry using the publish backoff returned by the use case', async () => {
    const { service, execute } = createService({
      results: [
        {
          claimed: 1,
          published: 0,
          failed: 1,
          nextRetryDelayMs: 4000,
        },
        { claimed: 0, published: 0, failed: 0 },
      ],
    });

    service.trigger();
    await jest.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(3999);
    expect(execute).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(execute).toHaveBeenCalledTimes(2);

    service.onApplicationShutdown();
  });

  it('immediately continues draining when a full batch was claimed', async () => {
    const { service, execute } = createService({
      config: { OUTBOX_DISPATCH_BATCH_SIZE: '2' },
      results: [
        { claimed: 2, published: 2, failed: 0 },
        { claimed: 0, published: 0, failed: 0 },
      ],
    });

    service.trigger();
    await jest.advanceTimersByTimeAsync(0);

    expect(execute).toHaveBeenCalledTimes(2);
    service.onApplicationShutdown();
  });

  describe('an event created with a later due time on an idle system', () => {
    // The real use case over an in-memory outbox that honours dueBefore like the SQL claim does.
    const setup = (pollMs: string) => {
      const dueAt = Date.now() + 10 * 60_000;
      const events = [
        {
          id: 'delayed-event',
          // a simple event type the use case handles without a publisher of its own
          eventType: REEL_HLS_CACHE_EVENT_TYPE,
          aggregateId: 'r1',
          payload: { reelId: 'r1' },
          nextAttemptAt: new Date(dueAt),
          claimed: false,
          publishedAt: undefined as Date | undefined,
          attemptCount: 0,
        },
      ];
      const outbox = {
        claimPending: jest.fn(
          ({ dueBefore }: { dueBefore: Date; limit: number }) => {
            const due = events.filter(
              (e) =>
                !e.publishedAt && !e.claimed && e.nextAttemptAt <= dueBefore,
            );
            due.forEach((e) => {
              e.claimed = true;
              e.attemptCount += 1;
            });
            return Promise.resolve(due);
          },
        ),
        markPublished: jest.fn(({ eventId }: { eventId: string }) => {
          const event = events.find((e) => e.id === eventId);
          if (event) event.publishedAt = new Date();
          return Promise.resolve(true);
        }),
        markFailed: jest.fn(),
      };
      const publish = jest.fn().mockResolvedValue(undefined);
      const useCase = new DispatchOutboxEventsUseCase(
        outbox as never,
        { publish: jest.fn() },
        { publish: jest.fn() },
        { invalidateReels: publish } as never,
        {} as never,
      );
      const configService = {
        get: jest.fn((key: string) =>
          key === 'OUTBOX_DUE_POLL_MS' ? pollMs : undefined,
        ),
      } as unknown as ConfigService;
      const service = new OutboxDispatcherService(configService, useCase);
      return { service, events, publish, dueAt };
    };

    it('is published within one poll interval after it is due, and not before', async () => {
      const { service, events, publish, dueAt } = setup('30000');

      service.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);
      expect(publish).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(10 * 60_000 - 1);
      expect(publish).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(30_001);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(events[0].publishedAt!.getTime() - dueAt).toBeLessThanOrEqual(
        30_000,
      );

      service.onApplicationShutdown();
    });

    it('would have waited for the hourly sweep without the poll', async () => {
      const { service, publish } = setup('30000');
      // Reproduce the old behaviour by stopping the poll right after startup.
      service.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);
      const timers = service as unknown as {
        duePollTimer?: ReturnType<typeof setInterval>;
      };
      clearInterval(timers.duePollTimer);

      await jest.advanceTimersByTimeAsync(30 * 60_000);
      expect(publish).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(30 * 60_000);
      expect(publish).toHaveBeenCalledTimes(1);

      service.onApplicationShutdown();
    });
  });
});
