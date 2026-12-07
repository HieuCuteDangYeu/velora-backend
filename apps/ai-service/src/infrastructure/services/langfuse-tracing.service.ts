import {
  propagateAttributes,
  startActiveObservation,
  startObservation,
  type LangfuseObservationType,
  type LangfuseSpan,
} from '@langfuse/tracing';
import { Injectable } from '@nestjs/common';
import type { StructuredLlmCallDiagnostics } from '@ai/domain/interfaces/structured-llm.service.interface';
import type { RagMonitoringSnapshot } from '@ai/domain/interfaces/rag-monitoring-trace.interface';
import type { RagHierarchyShadowObservation } from '@ai/domain/interfaces/rag-hierarchy-shadow-observation.repository.interface';
import {
  langfuseEnabled,
  redactLangfuseValue,
  sanitizeRagSnapshot,
} from './langfuse-telemetry';

export interface RagTraceRootMetadata {
  productionExecutionId: string;
  userId: string;
  conversationId: string;
  userMessage?: string;
  release?: string;
  environment?: string;
  /** Set when the turn runs with non-default component flags (ablation experiments). */
  experiment?: { nonDefault: string[]; flags: Record<string, unknown> };
}

type SafeSummary = Record<string, unknown>;

const SAFE_KEYS = new Set([
  'model',
  'modelRole',
  'providerStatus',
  'providerCategory',
  'providerCode',
  'decisionSource',
  'errorCode',
  'latencyMs',
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'reasoningTokens',
  'retrievedCount',
  'rerankedCount',
  'queryCount',
  'semanticCandidateCount',
  'hydratedCandidateCount',
  'returnedChunkCount',
  'coverage',
  'factualClaimCount',
  'supportedClaimCount',
  'passed',
  'confidence',
  'requiresRevision',
  'answerGenerationMode',
  'answerFallbackReason',
  'finalFailureSource',
  'toolName',
  'toolStatus',
  'itemCount',
  'stepCount',
  'toolCallCount',
  'requiredToolsSucceeded',
]);

@Injectable()
export class LangfuseTracingService {
  private readonly enabled = langfuseEnabled();
  private readonly captureContent =
    process.env.LANGFUSE_CAPTURE_CONTENT?.trim().toLowerCase() === 'true';

  async withRoot<T>(
    metadata: RagTraceRootMetadata,
    operation: (root?: LangfuseSpan) => Promise<T>,
  ): Promise<T> {
    if (!this.enabled) return operation();

    return startActiveObservation('rag.workflow', async (root) => {
      if (root.otelSpan.isRecording()) {
        root.otelSpan.setAttribute(
          'langfuse.session.id',
          metadata.conversationId,
        );
        root.otelSpan.setAttribute('langfuse.user.id', metadata.userId);
      }
      return propagateAttributes(
        {
          traceName: 'velora-rag',
          ...(metadata.userId ? { userId: metadata.userId } : {}),
          ...(metadata.conversationId
            ? { sessionId: metadata.conversationId }
            : {}),
          version: metadata.release,
          tags: [
            'velora',
            'rag',
            ...(metadata.experiment?.nonDefault.length
              ? [
                  'experiment',
                  ...metadata.experiment.nonDefault.map(
                    (name) =>
                      `flag:${name}=${JSON.stringify(metadata.experiment!.flags[name])}`,
                  ),
                ]
              : []),
          ],
          metadata: {
            ...(metadata.experiment?.nonDefault.length
              ? {
                  experimentFlags: JSON.stringify(
                    Object.fromEntries(
                      metadata.experiment.nonDefault.map((name) => [
                        name,
                        metadata.experiment!.flags[name],
                      ]),
                    ),
                  ).slice(0, 190),
                }
              : {}),
            productionExecutionId: metadata.productionExecutionId,
            environment: metadata.environment || 'unknown',
            release: metadata.release || 'unknown',
            service: 'ai-service',
          },
        },
        async () => {
          root.update({
            input: {
              conversationId: metadata.conversationId,
              userId: metadata.userId,
              productionExecutionId: metadata.productionExecutionId,
              ...(this.captureContent && metadata.userMessage
                ? { query: metadata.userMessage.slice(0, 2_000) }
                : {}),
            },
          });
          return operation(root);
        },
      );
    });
  }

  setRootOutput(
    root: LangfuseSpan | undefined,
    output: SafeSummary,
    answer?: string,
    snapshot?: RagMonitoringSnapshot,
  ): void {
    root?.update({
      ...(output.outcome === 'FAILED' ? { level: 'ERROR' as const } : {}),
      output: redactLangfuseValue({
        ...output,
        ...(snapshot
          ? {
              schemaVersion: 'rag-monitoring-v1',
              ragTrace: sanitizeRagSnapshot(snapshot),
            }
          : {}),
        ...(this.captureContent && answer
          ? { response: answer.slice(0, 4_000) }
          : {}),
      }),
    });
  }

  async observe<T>(
    name: string,
    operation: () => Promise<T>,
    input: SafeSummary = {},
    asType: LangfuseObservationType = 'span',
  ): Promise<T> {
    if (!this.enabled) return operation();

    const startedAt = Date.now();
    return startActiveObservation(
      `rag.${name}`,
      async (observation) => {
        observation.update({ input: redactLangfuseValue(input) });
        try {
          const result = await operation();
          observation.update({
            output: this.summary(result, Date.now() - startedAt),
          });
          return result;
        } catch (error: unknown) {
          observation.update({
            level: 'ERROR',
            statusMessage: this.errorCode(error),
            output: { status: 'FAILED', latencyMs: Date.now() - startedAt },
          });
          throw error;
        }
      },
      { asType } as never,
    );
  }

  observeSync<T>(
    name: string,
    operation: () => T,
    input: SafeSummary = {},
    asType: LangfuseObservationType = 'span',
  ): T {
    if (!this.enabled) return operation();

    const observation = startObservation(
      `rag.${name}`,
      { input: redactLangfuseValue(input) },
      { asType } as never,
    );
    const startedAt = Date.now();
    try {
      const result = operation();
      observation.update({
        output: this.summary(result, Date.now() - startedAt),
      });
      observation.end();
      return result;
    } catch (error: unknown) {
      observation.update({
        level: 'ERROR',
        statusMessage: this.errorCode(error),
        output: { status: 'FAILED', latencyMs: Date.now() - startedAt },
      });
      observation.end();
      throw error;
    }
  }

  recordSemanticCalls(calls?: readonly StructuredLlmCallDiagnostics[]): void {
    if (!this.enabled) return;

    for (const call of calls ?? []) {
      const role = call.modelRole?.trim().toLowerCase() || 'unknown';
      const usageDetails: Record<string, number> = {};
      const usage = call.usage;
      if (usage?.inputTokens !== undefined)
        usageDetails.input = usage.inputTokens;
      if (usage?.outputTokens !== undefined)
        usageDetails.output = usage.outputTokens;
      const totalTokens =
        usage?.totalTokens ??
        (usage?.inputTokens !== undefined && usage?.outputTokens !== undefined
          ? usage.inputTokens + usage.outputTokens
          : undefined);
      if (totalTokens !== undefined) usageDetails.total = totalTokens;

      const generation = startObservation(
        `llm.${role}`,
        {
          model: call.model,
          input: { modelRole: call.modelRole || 'UNKNOWN' },
          output: {
            providerStatus: call.providerStatus,
            ...(call.finishReason ? { finishReason: call.finishReason } : {}),
            ...(call.errorCode ? { errorCode: call.errorCode } : {}),
          },
          ...(Object.keys(usageDetails).length > 0 ? { usageDetails } : {}),
          metadata: {
            modelRole: call.modelRole || 'UNKNOWN',
            attempt: String(call.attempt),
            latencyMs: String(call.latencyMs),
            providerStatus: String(call.providerStatus),
            ...(call.providerCategory
              ? { providerCategory: call.providerCategory }
              : {}),
            ...(call.endpointContract
              ? { endpointContract: call.endpointContract }
              : {}),
            ...(call.schemaVersion
              ? { schemaVersion: call.schemaVersion }
              : {}),
            ...(usage?.reasoningTokens !== undefined
              ? { reasoningTokens: usage.reasoningTokens }
              : {}),
          },
        },
        {
          asType: 'generation',
          startTime: new Date(
            Date.now() - Math.max(0, Math.floor(call.latencyMs)),
          ),
        },
      );
      generation.end();
    }
  }

  recordHierarchyShadow(value: RagHierarchyShadowObservation): void {
    if (!this.enabled) return;
    const observation = startObservation('rag.hierarchy-shadow', {
      output: redactLangfuseValue({
        schemaVersion: 'rag-hierarchy-shadow-v1',
        ...(this.captureContent
          ? { query: value.queryText.slice(0, 2_000) }
          : {}),
        userId: value.userId,
        conversationId: value.conversationId,
        retrievalMode: value.retrievalMode,
        requiredEvidence: value.requiredEvidence,
        directChunkIds: value.directChunkIds,
        hierarchicalChunkIds: value.hierarchicalChunkIds,
        directCount: value.directChunkIds.length,
        hierarchicalCount: value.hierarchicalChunkIds.length,
        directMs: value.directMs,
        hierarchicalMs: value.hierarchicalMs,
        overlapAtK: value.overlapAtK,
        jaccard: value.jaccard,
      }),
    });
    observation.end();
  }

  summary(value: unknown, latencyMs?: number): SafeSummary {
    const summary: SafeSummary = {};
    this.collect(value, summary, 0);
    if (latencyMs !== undefined) summary.latencyMs = latencyMs;
    return redactLangfuseValue(summary) as SafeSummary;
  }

  private collect(value: unknown, summary: SafeSummary, depth: number): void {
    if (depth > 4 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value
        .slice(0, 8)
        .forEach((item) => this.collect(item, summary, depth + 1));
      return;
    }

    for (const [key, child] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (SAFE_KEYS.has(key) && this.isSafeScalar(child)) {
        summary[key] ??= child;
      }
      if (child && typeof child === 'object') {
        this.collect(child, summary, depth + 1);
      }
    }
  }

  private isSafeScalar(
    value: unknown,
  ): value is string | number | boolean | null {
    return (
      value === null ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && value.length <= 120)
    );
  }

  private errorCode(error: unknown): string {
    if (!error || typeof error !== 'object') return 'UNKNOWN_ERROR';
    const record = error as Record<string, unknown>;
    const code = record.code;
    return typeof code === 'string' && code.length <= 120
      ? code
      : error instanceof Error
        ? error.name
        : 'UNKNOWN_ERROR';
  }
}
