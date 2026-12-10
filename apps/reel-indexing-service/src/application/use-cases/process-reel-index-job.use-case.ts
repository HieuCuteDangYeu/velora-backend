import { inspect } from 'node:util';
import type { ReelIndexJob } from '@common/processing/interfaces/reel-index-job.interface';
import type { IIndexingContentService } from '@indexing/domain/interfaces/content-service.interface';
import type { IIndexCheckpointRepository } from '@indexing/domain/interfaces/index-checkpoint.repository.interface';
import type { IReelIndexWorkflow } from '@indexing/domain/interfaces/reel-index-workflow.interface';
import type { ISemanticCandidateLifecycle } from '@indexing/domain/interfaces/semantic-candidate-lifecycle.interface';
import {
  ProjectionPendingError,
  ProjectionSupersededError,
} from '@indexing/domain/interfaces/reel-vector-store.interface';
import { Inject, Injectable, Logger } from '@nestjs/common';

export type ProcessReelIndexJobResult =
  | { status: 'COMPLETED' | 'DUPLICATE' | 'STALE' | 'PROJECTION_PENDING' }
  | { status: 'RETRY' | 'PERMANENT_FAILURE' | 'QUOTA_ROTATE'; error: string };

/**
 * Provider quota is a cohort-level condition, so retrying the same Reel in
 * the bounded RabbitMQ retry lane only burns more requests and produces no
 * evidence. The scheduled visual cohort will select the failed Reel again
 * after the provider's daily allocation is available.
 */
export function isDeferredProviderQuotaFailure(detail: string): boolean {
  return /visual provider rate limit or quota exhausted|daily free allocation|workers ai.*\b429\b/i.test(
    detail,
  );
}

function describeThrown(value: unknown): string {
  return inspect(value, {
    depth: 4,
    breakLength: Infinity,
    maxStringLength: 500,
  })
    .replace(
      /((?:authorization|api[-_]?key|token|secret|password|cookie)['"]?\s*[:=]\s*)('[^']*'|"[^"]*"|Bearer \S+|[^,}\s]+)/gi,
      '$1[redacted]',
    )
    .slice(0, 2000);
}

@Injectable()
export class ProcessReelIndexJobUseCase {
  private readonly logger = new Logger(ProcessReelIndexJobUseCase.name);

  constructor(
    @Inject('IReelIndexWorkflow')
    private readonly workflow: IReelIndexWorkflow,
    @Inject('IIndexCheckpointRepository')
    private readonly checkpoints: IIndexCheckpointRepository,
    @Inject('IIndexingContentService')
    private readonly content: IIndexingContentService,
    @Inject('ISemanticCandidateLifecycle')
    private readonly candidateLifecycle: ISemanticCandidateLifecycle,
  ) {}

  async execute(input: {
    job: ReelIndexJob;
    allowReclaim: boolean;
    allowRetry: boolean;
    /**
     * When the failure is a spent provider quota, hand the job back to be put at the back of its
     * lane (QUOTA_ROTATE) instead of recording the reel as failed. The caller decides how long
     * a job may keep rotating.
     */
    allowQuotaRotation?: boolean;
    retryNumber?: number;
    queuedAt?: string;
  }): Promise<ProcessReelIndexJobResult> {
    try {
      const status = await this.workflow.execute({
        job: input.job,
        allowReclaim: input.allowReclaim,
        retryNumber: input.retryNumber,
        queuedAt: input.queuedAt,
      });
      return { status };
    } catch (error: unknown) {
      if (error instanceof ProjectionSupersededError)
        return { status: 'STALE' };
      if (error instanceof ProjectionPendingError)
        return { status: 'PROJECTION_PENDING' };
      const detail = error instanceof Error ? error.message : String(error);
      // A thrown plain object stringifies to "[object Object]"; keep its content for the log and the attempt row.
      const diagnostic =
        error instanceof Error ? detail : describeThrown(error);
      this.logger.error(`Index job ${input.job.jobId} failed: ${diagnostic}`);
      await this.checkpoints
        .fail(input.job.indexAttemptId, diagnostic)
        .catch(() => undefined);

      // Safe for pre-commit failures: only inactive candidate rows are removed.
      // Commit-node failures perform their own reversible activation rollback.
      await this.candidateLifecycle
        .discardCandidate({
          reelId: input.job.reelId,
          indexAttemptId: input.job.indexAttemptId,
        })
        .catch(() => undefined);

      const quotaFailure = isDeferredProviderQuotaFailure(detail);
      if (quotaFailure && input.allowQuotaRotation) {
        return { status: 'QUOTA_ROTATE', error: detail };
      }
      if (input.allowRetry && !quotaFailure) {
        return { status: 'RETRY', error: detail };
      }

      await this.content
        .failIndexing({
          reelId: input.job.reelId,
          indexAttemptId: input.job.indexAttemptId,
          errorDetail: detail,
        })
        .catch(() => undefined);
      return { status: 'PERMANENT_FAILURE', error: detail };
    }
  }
}
