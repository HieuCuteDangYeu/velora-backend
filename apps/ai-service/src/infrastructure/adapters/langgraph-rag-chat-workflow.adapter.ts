import { BuildRagCitationsUseCase } from '@ai/application/use-cases/build-rag-citations.use-case';
import {
  BuildGroundedAnswerRevisionUseCase,
  type GroundedAnswerRevision,
} from '@ai/application/use-cases/build-grounded-answer-revision.use-case';
import { CheckContextSufficiencyUseCase } from '@ai/application/use-cases/check-context-sufficiency.use-case';
import { ContextToolAgentUseCase } from '@ai/application/use-cases/context-tool-agent.use-case';
import { CreateNoContextAnswerUseCase } from '@ai/application/use-cases/create-no-context-answer.use-case';
import {
  DraftAnswerGenerationError,
  GenerateDraftAnswerUseCase,
  type RagDraftAnswer,
} from '@ai/application/use-cases/generate-draft-answer.use-case';
import { formatRecallQuote } from '@ai/domain/services/rank-recalled-messages';
import { RecallConversationContextUseCase } from '@ai/application/use-cases/recall-conversation-context.use-case';
import { MemoryAgentUseCase } from '@ai/application/use-cases/memory-agent.use-case';
import { PlanRetrievalUseCase } from '@ai/application/use-cases/plan-retrieval.use-case';
import { QueryRouterAgentUseCase } from '@ai/application/use-cases/query-router-agent.use-case';
import { RerankRetrievedEvidenceUseCase } from '@ai/application/use-cases/rerank-retrieved-evidence.use-case';
import { RetrieveReelEvidenceUseCase } from '@ai/application/use-cases/retrieve-reel-evidence.use-case';
import { RewriteRetrievalQueryUseCase } from '@ai/application/use-cases/rewrite-retrieval-query.use-case';
import { BuildRagGuardrailSummaryUseCase } from '@ai/application/use-cases/build-rag-guardrail-summary.use-case';
import { BuildRagTraceSnapshotUseCase } from '@ai/application/use-cases/build-rag-trace-snapshot.use-case';
import { ScreenRagInputUseCase } from '@ai/application/use-cases/screen-rag-input.use-case';
import {
  RAG_OUTPUT_REFUSAL_MESSAGE,
  ScreenRagResultUseCase,
} from '@ai/application/use-cases/screen-rag-result.use-case';
import { StreamFinalAnswerUseCase } from '@ai/application/use-cases/stream-final-answer.use-case';
import { VerifierAgentUseCase } from '@ai/application/use-cases/verifier-agent.use-case';
import type {
  IContentService,
  TranscriptMatch,
} from '@ai/domain/interfaces/content-service.interface';
import type {
  IRagChatWorkflow,
  RagAgentToolName,
  RagChatWorkflowInput,
  RagChatWorkflowResult,
  RagChatWorkflowState,
  RagChatRouteDecision,
  RagVerificationResult,
  RagRequiredEvidence,
  RagRouterSemanticInconsistencyDetails,
  RagRouterSemanticInconsistencyType,
  RagStructuredCallFailureDiagnostic,
  RagRetrievalExecutionDiagnostics,
  RagRetrievalPlan,
} from '@ai/domain/interfaces/rag-chat-workflow.interface';
import type { StructuredLlmCallDiagnostics } from '@ai/domain/interfaces/structured-llm.service.interface';
import type {
  RagTelemetryEvent,
  RagTelemetryTokenUsage,
} from '@common/ai/dtos/rag-telemetry.dto';
import { END, START, StateGraph, StateSchema } from '@langchain/langgraph';
import {
  DEFAULT_RAG_EXPERIMENT_FLAGS,
  effectiveRagExperimentFlags,
  nonDefaultFlagNames,
  resolveRagExperimentFlags,
  type RagExperimentFlags,
} from '@common/ai/rag-experiment-flags';
import { runWithExperimentFlags } from '@ai/domain/services/rag-experiment-scope';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { randomUUID } from 'node:crypto';
import { z } from 'zod/v4';
import { LangfuseTracingService } from '@ai/infrastructure/services/langfuse-tracing.service';
import {
  boundRecentMessages,
  boundPromptText,
  preserveReelCoverage,
  readRagPromptBounds,
} from '@ai/domain/services/rag-prompt-bounds';
import { asksForReelsLikePhoto } from '@ai/domain/services/rag-photo-reel-request';
import { allowsGroundedGeneration } from '@ai/domain/services/rag-context-policy';
import {
  attachReelIdsByTitle,
  needsLegacyReelIds,
  resolveImpliedReelScope,
} from '@ai/domain/services/rag-implied-reel-scope';
import {
  LONG_RANGE_SECONDS,
  markLongRangeTurn,
  runTurnScope,
} from '@ai/domain/services/long-range-turn';
import { isTimeRangeSummaryQuestion } from '@ai/domain/services/rag-prompt-bounds';
import { matchTranscriptTimestamp } from '@ai/domain/services/rag-source-retrieval-plan';
import {
  chapterRangeQuestion,
  matchChapterTitle,
  parseDescriptionChapters,
} from '@ai/domain/services/reel-chapters';
import type { IReelSemanticIndexService } from '@ai/domain/interfaces/reel-semantic-index.service.interface';
import { resolveOpeningTranscriptWindow } from '@ai/domain/services/rag-transcript-sentence-selection';
import {
  buildRagImageSearchQuery,
  withRagImageHint,
} from '@ai/domain/services/rag-image-context';
import type { GuardrailFinding } from '@ai/domain/services/rag-guardrail/rag-guardrail.types';

const RagChatStateSchema = new StateSchema({
  userId: z.string(),
  conversationId: z.string(),
  userMessage: z.string(),
  memory: z.any().optional(),
  replyToReelId: z.string().optional(),
  /** Title of the Reel the answer is about when it was implied rather than named, to tell the user. */
  impliedReelTitle: z.string().optional(),
  images: z.array(z.any()).optional(),
  experimentFlags: z.any().optional(),
  accessibleReelIds: z.array(z.string()).default([]),
  hasSharedReelContext: z.boolean().default(false),

  route: z.any().optional(),
  retrievalPlan: z.any().optional(),
  retrievalRepairQuery: z.string().optional(),

  retrievedChunks: z.array(z.any()).default([]),
  rerankedChunks: z.array(z.any()).default([]),
  retrievalExecution: z.any().optional(),
  contextToolExecution: z.any().optional(),
  retrievalReady: z.boolean().default(false),

  recommendedReels: z.array(z.any()).default([]),
  suggestedQueries: z.array(z.string()).default([]),

  contextSufficiency: z.any().optional(),

  conversationMemory: z.any().optional(),
  userMemories: z.any().optional(),
  memorySelection: z.any().optional(),
  recalledMessages: z.array(z.any()).optional(),
  recallQuote: z.any().optional(),
  memoryReady: z.boolean().default(false),

  answer: z.string().optional(),
  answerClaims: z.array(z.any()).optional(),
  answerDiagnostics: z.array(z.any()).default([]),
  generationEvidence: z.array(z.any()).optional(),
  answerGenerationMode: z
    .enum([
      'SYNTHESIZED',
      'EXTRACTIVE_TRANSCRIPT_FALLBACK',
      'EXTRACTIVE_EVIDENCE_FALLBACK',
      'FAILURE_FALLBACK',
    ])
    .optional(),
  answerFallbackReason: z
    .enum(['ANSWER_GENERATION_FAILURE', 'UNUSABLE_SYNTHESIS'])
    .optional(),
  verification: z.any().optional(),
  citations: z.array(z.any()).default([]),
  citationCoverage: z.any().optional(),
  citationDiagnostics: z.any().optional(),
  groundedRevision: z.any().optional(),
  draftHistory: z.array(z.any()).default([]),
  draftRevision: z.number().default(0),
  citationAttempts: z.array(z.any()).default([]),
  nextDraftSource: z.any().default('INITIAL'),
  finalFailureSource: z.any().default('UNKNOWN'),
  failureDiagnostics: z.any().optional(),

  retryCount: z.number().default(0),
  retrievalRetryCount: z.number().default(0),
  citationRetryCount: z.number().default(0),
  workflowStartedAt: z.number().optional(),
});

@Injectable()
export class LangGraphRagChatWorkflowAdapter implements IRagChatWorkflow {
  private readonly logger = new Logger(LangGraphRagChatWorkflowAdapter.name);
  private readonly executionContexts = new WeakMap<
    Record<string, number>,
    {
      failedNode?: string;
      route?: RagChatRouteDecision;
      retrievalPlan?: RagRetrievalPlan;
      retrievalExecution?: RagRetrievalExecutionDiagnostics;
      tokenUsage: RagTelemetryTokenUsage[];
      /** Evidence the guardrail dropped before the prompt (only when the evidence check enforces). */
      guardrailFindings: GuardrailFinding[];
      /** Component flags of this turn. */
      flags: RagExperimentFlags;
      /** Steps this turn skipped because of a component flag, in the order they were reached. */
      skippedNodes: string[];
      /** Node label -> the flag that disables part or all of it; shown on the node's trace span. */
      skipReasons: Map<string, string>;
    }
  >();

  constructor(
    private readonly queryRouterAgentUseCase: QueryRouterAgentUseCase,
    private readonly planRetrievalUseCase: PlanRetrievalUseCase,
    private readonly retrieveReelEvidenceUseCase: RetrieveReelEvidenceUseCase,
    private readonly rerankRetrievedEvidenceUseCase: RerankRetrievedEvidenceUseCase,
    private readonly rewriteRetrievalQueryUseCase: RewriteRetrievalQueryUseCase,
    private readonly checkContextSufficiencyUseCase: CheckContextSufficiencyUseCase,
    private readonly memoryAgentUseCase: MemoryAgentUseCase,
    private readonly generateDraftAnswerUseCase: GenerateDraftAnswerUseCase,
    private readonly verifierAgentUseCase: VerifierAgentUseCase,
    private readonly streamFinalAnswerUseCase: StreamFinalAnswerUseCase,
    private readonly createNoContextAnswerUseCase: CreateNoContextAnswerUseCase,
    private readonly buildRagCitationsUseCase: BuildRagCitationsUseCase,
    private readonly buildRagTraceSnapshotUseCase: BuildRagTraceSnapshotUseCase,
    private readonly config: ConfigService,

    @Inject('IContentService')
    private readonly contentService: IContentService,
    private readonly buildGroundedAnswerRevisionUseCase?: BuildGroundedAnswerRevisionUseCase,
    @Optional()
    @Inject('MONITORING_SERVICE_RMQ')
    private readonly monitoringClient?: ClientProxy,
    @Optional()
    private readonly langfuseTracing?: LangfuseTracingService,
    @Optional()
    private readonly contextToolAgentUseCase?: ContextToolAgentUseCase,
    @Optional()
    private readonly screenRagInputUseCase?: ScreenRagInputUseCase,
    @Optional()
    private readonly screenRagResultUseCase?: ScreenRagResultUseCase,
    @Optional()
    private readonly buildRagGuardrailSummaryUseCase?: BuildRagGuardrailSummaryUseCase,
    @Optional()
    private readonly recallConversationContextUseCase?: RecallConversationContextUseCase,
    @Optional()
    @Inject('IReelSemanticIndexService')
    private readonly reelSemanticIndex?: IReelSemanticIndexService,
  ) {}

  async execute(input: RagChatWorkflowInput): Promise<RagChatWorkflowResult> {
    const productionExecutionId = randomUUID();
    // The flags this turn was asked to run with (environment unless the caller resolved a per-request set),
    // and what the pipeline actually does under them (the naive baseline switches several steps off).
    const requested =
      input.experimentFlags ?? resolveRagExperimentFlags({}).flags;
    const flags = effectiveRagExperimentFlags(requested);
    const nonDefault = nonDefaultFlagNames(requested);
    const run = (root?: import('@langfuse/tracing').LangfuseSpan) =>
      runWithExperimentFlags(requested, () =>
        runTurnScope(() =>
          this.executeWorkflow(
            { ...input, experimentFlags: flags },
            productionExecutionId,
            root,
            nonDefault,
          ),
        ),
      );

    return this.langfuseTracing
      ? this.langfuseTracing.withRoot(
          {
            productionExecutionId,
            userId: input.userId,
            conversationId: input.conversationId,
            userMessage: input.message,
            release: process.env.LANGFUSE_RELEASE || process.env.RELEASE_SHA,
            environment:
              process.env.LANGFUSE_TRACING_ENVIRONMENT || process.env.NODE_ENV,
            ...(nonDefault.length
              ? { experiment: { nonDefault, flags: { ...requested } } }
              : {}),
          },
          run,
        )
      : run();
  }

  private async executeWorkflow(
    input: RagChatWorkflowInput,
    productionExecutionId: string,
    root?: import('@langfuse/tracing').LangfuseSpan,
    nonDefaultFlags: string[] = [],
  ): Promise<RagChatWorkflowResult> {
    const nodeTimings: Record<string, number> = {};
    const flags = input.experimentFlags ?? DEFAULT_RAG_EXPERIMENT_FLAGS;
    const executionContext: {
      failedNode?: string;
      route?: RagChatRouteDecision;
      retrievalPlan?: RagRetrievalPlan;
      retrievalExecution?: RagRetrievalExecutionDiagnostics;
      tokenUsage: RagTelemetryTokenUsage[];
      guardrailFindings: GuardrailFinding[];
      flags: RagExperimentFlags;
      skippedNodes: string[];
      skipReasons: Map<string, string>;
    } = {
      tokenUsage: [],
      guardrailFindings: [],
      flags,
      skippedNodes: [],
      skipReasons: new Map(),
    };
    this.executionContexts.set(nodeTimings, executionContext);
    const graph = flags.NAIVE_RAG
      ? this.buildNaiveGraph(nodeTimings)
      : this.buildGraph(nodeTimings);
    const startedAt = Date.now();

    const initialState: RagChatWorkflowState = {
      userId: input.userId,
      conversationId: input.conversationId,
      userMessage: input.message,
      memory: input.memory,
      replyToReelId: input.replyToReelId,
      images: input.images,
      experimentFlags: flags,
      accessibleReelIds: [],
      hasSharedReelContext: false,
      retrievedChunks: [],
      rerankedChunks: [],
      retrievalReady: false,
      recommendedReels: [],
      suggestedQueries: [],
      memoryReady: false,
      answerDiagnostics: [],
      citations: [],
      retryCount: 0,
      retrievalRetryCount: 0,
      citationRetryCount: 0,
      draftHistory: [],
      draftRevision: 0,
      citationAttempts: [],
      nextDraftSource: 'INITIAL',
      finalFailureSource: 'UNKNOWN',
      workflowStartedAt: startedAt,
    };

    let result: RagChatWorkflowState = initialState;
    let outcome: RagTelemetryEvent['outcome'] = 'FAILED';

    // In shadow mode guardrails only record what they would have done. A check
    // that enforces (evidence: drops a chunk, output: replaces the answer) acts
    // only on a high-severity finding, and no guardrail can fail a request.
    const guardrailFindings: GuardrailFinding[] = [];
    this.recordGuardrail(guardrailFindings, () =>
      this.screenRagInputUseCase?.execute({ message: input.message }),
    );

    try {
      result = await graph.invoke(initialState, { recursionLimit: 64 });
      outcome = 'SUCCEEDED';
      this.recordGuardrail(guardrailFindings, () =>
        this.screenRagResultUseCase?.execute({
          answer: result.answer ?? '',
          userMessage: input.message,
          citations: result.citations ?? [],
          accessibleReelIds: result.accessibleReelIds ?? [],
          evidence: result.rerankedChunks ?? [],
        }),
      );

      if (
        this.screenRagResultUseCase?.blocksAnswer(guardrailFindings) ||
        result.answer === RAG_OUTPUT_REFUSAL_MESSAGE
      ) {
        // The refused answer is also what traces and telemetry keep, so a leak is not stored.
        this.logger.warn(
          `[Guardrail] execution=${productionExecutionId} mode=enforce blockedOutput=true output=${[...new Set(guardrailFindings.filter((f) => f.check === 'output').map((f) => f.code))].join(',')}`,
        );
        result = {
          ...result,
          answer: RAG_OUTPUT_REFUSAL_MESSAGE,
          citations: [],
          recommendedReels: [],
          suggestedQueries: [],
        };
      }

      return {
        answer: this.withImpliedReelNote(result),
        citations: result.citations ?? [],
        recommendedReels: result.recommendedReels ?? [],
        suggestedQueries: result.suggestedQueries ?? [],
        ...(nonDefaultFlags.length > 0
          ? {
              experiment: {
                nonDefaultFlags,
                skippedNodes: [...executionContext.skippedNodes],
                ...(root?.traceId ? { langfuseTraceId: root.traceId } : {}),
              },
            }
          : {}),
      };
    } catch (error: unknown) {
      const retrievalExecution = executionContext.retrievalExecution;
      const route = executionContext.route;
      const retrievalPlan = executionContext.retrievalPlan;
      result = {
        ...result,
        ...(route ? { route } : {}),
        ...(retrievalPlan ? { retrievalPlan } : {}),
        ...(retrievalExecution ? { retrievalExecution } : {}),
        finalFailureSource: this.failureSource(error),
        failureDiagnostics: this.buildFailureDiagnostics(
          error,
          executionContext.failedNode,
        ),
      };
      this.recordTokenUsage(
        nodeTimings,
        result.failureDiagnostics?.semanticCalls,
      );
      throw error;
    } finally {
      const latencyMs = Date.now() - startedAt;
      const tokenUsage = executionContext.tokenUsage;
      guardrailFindings.push(...executionContext.guardrailFindings);
      const guardrail =
        this.buildRagGuardrailSummaryUseCase?.execute(guardrailFindings);
      if (guardrail && guardrail.findingCount > 0) {
        const line = `[Guardrail] execution=${productionExecutionId} mode=${guardrail.mode} wouldBlock=${guardrail.wouldBlock} input=${guardrail.inputCodes.join(',') || '-'} evidence=${guardrail.evidenceCodes.join(',') || '-'} output=${guardrail.outputCodes.join(',') || '-'}`;
        if (guardrail.wouldBlock) this.logger.warn(line);
        else this.logger.log(line);
      }
      this.executionContexts.delete(nodeTimings);
      try {
        this.langfuseTracing?.setRootOutput(
          root,
          {
            outcome,
            latencyMs,
            productionExecutionId,
            retrievedCount: result.retrievedChunks.length,
            rerankedCount: result.rerankedChunks.length,
            fallbackUsed: Boolean(result.answerFallbackReason),
            ...(guardrail ? { guardrail } : {}),
            ...(nonDefaultFlags.length > 0
              ? {
                  experiment: {
                    nonDefaultFlags,
                    skippedNodes: [...executionContext.skippedNodes],
                  },
                }
              : {}),
          },
          result.answer,
          root
            ? this.buildRagTraceSnapshotUseCase.execute({
                state: result,
                latencyMs,
                nodeTimings,
                productionExecutionId,
                langfuseTraceId: root.traceId,
              })
            : undefined,
        );
      } catch {
        this.logger.warn('Langfuse RAG diagnostics capture failed');
      }
      this.publishRagTelemetry(result, latencyMs, outcome, tokenUsage);
    }
  }

  /**
   * When the Reel was implied (no reply, no name), the answer starts with its title so a wrong guess is
   * visible and can be corrected. Only a grounded answer gets it; a refusal or a chat reply does not.
   */
  private withImpliedReelNote(result: RagChatWorkflowState): string {
    const answer = result.answer?.trim() ?? '';
    const title = result.impliedReelTitle?.trim();
    if (!answer || !title || !(result.citations?.length ?? 0)) return answer;

    const shown =
      title.length > 80 ? `${title.slice(0, 79).trimEnd()}…` : title;
    return `Re: “${shown}”\n\n${answer}`;
  }

  /**
   * Evidence that may reach the prompt. A no-op unless the evidence check
   * enforces; a failure keeps the evidence, since the guardrail must never fail a request.
   */
  private guardEvidence<T extends TranscriptMatch>(
    chunks: T[],
    nodeTimings: Record<string, number>,
  ): T[] {
    if (!this.screenRagResultUseCase || chunks.length === 0) return chunks;
    if (!this.flagsOf(nodeTimings).USE_EVIDENCE_GUARDRAIL) {
      this.noteSkipped(
        'evidenceGuardrail',
        'USE_EVIDENCE_GUARDRAIL=false',
        nodeTimings,
      );
      // Synchronous step, so a synchronous marker span: the trace shows the screening was skipped on purpose.
      this.langfuseTracing?.observeSync(
        'evidenceGuardrail',
        () => undefined,
        {
          node: 'evidenceGuardrail',
          skipped: true,
          skippedBy: 'USE_EVIDENCE_GUARDRAIL=false',
        },
        this.langfuseObservationType('evidenceGuardrail'),
      );
      return chunks;
    }
    try {
      const { kept, findings } =
        this.screenRagResultUseCase.filterEvidence(chunks);
      if (findings.length > 0) {
        this.executionContexts
          .get(nodeTimings)
          ?.guardrailFindings.push(...findings);
      }
      return kept;
    } catch (error: unknown) {
      this.logger.warn(
        `Guardrail evidence filtering failed: ${this.errorMessage(error)}`,
      );
      return chunks;
    }
  }

  private recordGuardrail(
    into: GuardrailFinding[],
    screen: () => GuardrailFinding[] | undefined,
  ): void {
    try {
      into.push(...(screen() ?? []));
    } catch (error: unknown) {
      this.logger.warn(
        `Guardrail screening failed: ${this.errorMessage(error)}`,
      );
    }
  }

  private publishRagTelemetry(
    state: RagChatWorkflowState,
    latencyMs: number,
    outcome: RagTelemetryEvent['outcome'],
    tokenUsage: RagTelemetryTokenUsage[],
  ): void {
    if (!this.monitoringClient) return;

    const routeDecisionSource = state.route?.diagnostics?.decisionSource;
    const event: RagTelemetryEvent = {
      eventId: randomUUID(),
      outcome,
      reelQuestionType: state.route?.reelQuestionType ?? 'NONE',
      latencyMs,
      retrievedChunks:
        state.retrievalExecution?.retrievedCount ??
        state.retrievedChunks.length,
      contextSufficient: state.contextSufficiency?.sufficient,
      verifierPassed: state.verification?.passed,
      fallbackUsed:
        state.answerFallbackReason !== undefined ||
        routeDecisionSource === 'LLM_FALLBACK' ||
        routeDecisionSource === 'FAIL_SAFE',
      retryCount: state.retryCount,
      retrievalRetryCount: state.retrievalRetryCount,
      citationRetryCount: state.citationRetryCount,
      finalFailureSource: state.finalFailureSource,
      tokenUsage,
      occurredAt: new Date().toISOString(),
    };

    try {
      this.monitoringClient.emit('rag.telemetry.ingest', event).subscribe({
        error: (error: unknown) => {
          this.logger.warn(
            `RAG telemetry publish failed: ${this.errorMessage(error)}`,
          );
        },
      });
    } catch (error) {
      this.logger.warn(
        `RAG telemetry publish failed: ${this.errorMessage(error)}`,
      );
    }
  }

  private recordTokenUsage(
    nodeTimings: Record<string, number>,
    calls?: readonly StructuredLlmCallDiagnostics[],
  ): void {
    this.langfuseTracing?.recordSemanticCalls(calls);
    const executionContext = this.executionContexts.get(nodeTimings);
    if (!executionContext) return;
    executionContext.tokenUsage.push(...this.tokenUsageFromCalls(calls));
  }

  private tokenUsageFromCalls(
    calls?: readonly StructuredLlmCallDiagnostics[],
  ): RagTelemetryTokenUsage[] {
    return (calls ?? []).flatMap((call) => {
      const usage = call.usage;
      if (!usage) return [];

      const inputTokens = this.nonNegativeInteger(usage.inputTokens);
      const outputTokens = this.nonNegativeInteger(usage.outputTokens);
      const explicitTotal = this.nonNegativeInteger(usage.totalTokens);
      const totalTokens =
        explicitTotal ?? (inputTokens ?? 0) + (outputTokens ?? 0);
      if (
        inputTokens === undefined &&
        outputTokens === undefined &&
        explicitTotal === undefined
      ) {
        return [];
      }

      return [
        {
          modelRole: call.modelRole?.trim() || 'UNKNOWN',
          model: call.model.trim() || 'unknown',
          inputTokens: inputTokens ?? 0,
          outputTokens: outputTokens ?? 0,
          totalTokens,
          reasoningTokens: this.nonNegativeInteger(usage.reasoningTokens),
        },
      ];
    });
  }

  private nonNegativeInteger(value: number | undefined): number | undefined {
    return Number.isFinite(value) && value !== undefined && value >= 0
      ? Math.floor(value)
      : undefined;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'unknown error';
  }

  private buildGraph(nodeTimings: Record<string, number>) {
    return new StateGraph(RagChatStateSchema)
      .addNode(
        'resolveReelContextNode',
        this.createResolveReelContextNode(nodeTimings),
      )
      .addNode('queryRouterNode', this.createQueryRouterNode(nodeTimings))
      .addNode(
        'retrievalPlannerNode',
        this.createRetrievalPlannerNode(nodeTimings),
      )
      .addNode('retrievalNode', this.createRetrievalNode(nodeTimings))
      .addNode('neuralRerankerNode', this.createNeuralRerankerNode(nodeTimings))
      .addNode(
        'contextToolAgentNode',
        this.createContextToolAgentNode(nodeTimings),
      )
      .addNode(
        'contextSufficiencyNode',
        this.createContextSufficiencyNode(nodeTimings),
      )
      .addNode(
        'retrievalRepairNode',
        this.createRetrievalRepairNode(nodeTimings),
      )
      .addNode('markRetrievalReadyNode', () => ({ retrievalReady: true }))
      .addNode('memorySelectorNode', this.createMemoryNode(nodeTimings))
      .addNode(
        'answerContextJoinNode',
        this.createAnswerContextJoinNode(nodeTimings),
      )
      .addNode('draftAnswerNode', this.createDraftAnswerNode(nodeTimings))
      .addNode('verifierNode', this.createVerifierNode(nodeTimings))
      .addNode('acceptDraftNode', this.createAcceptDraftNode())
      .addNode(
        'prepareAnswerRevisionNode',
        this.createPrepareAnswerRevisionNode(),
      )
      .addNode('citationNode', this.createCitationNode(nodeTimings))
      .addNode(
        'citationCoverageGateNode',
        this.createCitationCoverageGateNode(nodeTimings),
      )
      .addNode(
        'prepareCitationRevisionNode',
        this.createPrepareCitationRevisionNode(),
      )
      .addNode(
        'verificationFailureNode',
        this.createVerificationFailureNode(nodeTimings),
      )
      .addNode(
        'noContextAnswerNode',
        this.createNoContextAnswerNode(nodeTimings),
      )
      .addNode('finalAnswerNode', this.createFinalAnswerNode(nodeTimings))
      .addNode(
        'reelRecommendationNode',
        this.createReelRecommendationNode(nodeTimings),
      )

      .addEdge(START, 'resolveReelContextNode')
      .addEdge('resolveReelContextNode', 'queryRouterNode')
      .addConditionalEdges('queryRouterNode', this.routesAfterQueryRouter, [
        'retrievalPlannerNode',
        'memorySelectorNode',
        'contextToolAgentNode',
        'reelRecommendationNode',
        'noContextAnswerNode',
      ])
      .addEdge('retrievalPlannerNode', 'retrievalNode')
      .addEdge('retrievalNode', 'neuralRerankerNode')
      .addEdge('neuralRerankerNode', 'contextSufficiencyNode')
      .addConditionalEdges(
        'contextSufficiencyNode',
        this.routeAfterContextSufficiency,
        [
          'markRetrievalReadyNode',
          'retrievalRepairNode',
          'noContextAnswerNode',
        ],
      )
      .addConditionalEdges(
        'retrievalRepairNode',
        this.routeAfterRetrievalRepair,
        ['retrievalPlannerNode', 'contextToolAgentNode'],
      )
      .addEdge('contextToolAgentNode', 'contextSufficiencyNode')
      .addEdge('markRetrievalReadyNode', 'answerContextJoinNode')
      .addEdge('memorySelectorNode', 'answerContextJoinNode')
      .addConditionalEdges(
        'answerContextJoinNode',
        this.routeAfterContextJoin,
        ['draftAnswerNode', END],
      )
      .addEdge('draftAnswerNode', 'verifierNode')
      .addConditionalEdges('verifierNode', this.routeAfterVerifier, [
        'citationNode',
        'acceptDraftNode',
        'prepareAnswerRevisionNode',
        'verificationFailureNode',
      ])
      .addEdge('acceptDraftNode', 'citationNode')
      .addEdge('prepareAnswerRevisionNode', 'draftAnswerNode')
      .addEdge('citationNode', 'citationCoverageGateNode')
      .addConditionalEdges(
        'citationCoverageGateNode',
        this.routeAfterCitationCoverage,
        [
          'finalAnswerNode',
          'prepareCitationRevisionNode',
          'verificationFailureNode',
        ],
      )
      .addEdge('prepareCitationRevisionNode', 'draftAnswerNode')
      .addEdge('verificationFailureNode', 'finalAnswerNode')
      .addEdge('noContextAnswerNode', 'finalAnswerNode')
      .addEdge('finalAnswerNode', END)
      .addEdge('reelRecommendationNode', END)
      .compile();
  }

  /**
   * NAIVE_RAG baseline for ablations: the question goes straight to dense top-k retrieval and the top-k chunks
   * to the draft. No router, planner, rerank, sufficiency check, verifier, evidence screening or repair loops.
   * Access resolution, the draft, citations and the final answer step are the production ones, so answers stay
   * comparable. The input and output guardrails around the whole turn are unchanged.
   */
  private buildNaiveGraph(nodeTimings: Record<string, number>) {
    return new StateGraph(RagChatStateSchema)
      .addNode(
        'resolveReelContextNode',
        this.createResolveReelContextNode(nodeTimings),
      )
      .addNode('naiveSetupNode', this.createNaiveSetupNode(nodeTimings))
      .addNode('retrievalNode', this.createRetrievalNode(nodeTimings))
      .addNode('neuralRerankerNode', this.createNeuralRerankerNode(nodeTimings))
      .addNode('draftAnswerNode', this.createDraftAnswerNode(nodeTimings))
      .addNode('citationNode', this.createCitationNode(nodeTimings))
      .addNode('finalAnswerNode', this.createFinalAnswerNode(nodeTimings))
      .addEdge(START, 'resolveReelContextNode')
      .addEdge('resolveReelContextNode', 'naiveSetupNode')
      .addEdge('naiveSetupNode', 'retrievalNode')
      .addEdge('retrievalNode', 'neuralRerankerNode')
      .addEdge('neuralRerankerNode', 'draftAnswerNode')
      .addEdge('draftAnswerNode', 'citationNode')
      .addEdge('citationNode', 'finalAnswerNode')
      .addEdge('finalAnswerNode', END)
      .compile();
  }

  private createNaiveSetupNode(nodeTimings: Record<string, number>) {
    return (state: RagChatWorkflowState): Partial<RagChatWorkflowState> => {
      const flags = this.flagsOf(nodeTimings);
      for (const label of [
        'queryRouterNode',
        'retrievalPlannerNode',
        'contextSufficiencyNode',
        'verifierNode',
        'retrievalRepairNode',
      ]) {
        this.noteSkipped(label, 'NAIVE_RAG=true', nodeTimings);
      }
      // No router means no router-derived answer contract: the evidence-type requirement and the question type come from
      // the router, and requiring transcript AND visual evidence of every answer rejected any question that needs only
      // one of them (136 of 160 held-out turns ended in the no-context fallback). The question goes to the draft as is.
      const route: RagChatRouteDecision = {
        intent: 'REEL_VIDEO_QUESTION',
        referenceTarget: state.hasSharedReelContext ? 'SHARED_REEL' : 'NONE',
        needsRetrieval: true,
        needsUserMemory: false,
        needsConversationSummary: false,
        needsVerification: false,
        reelQuestionType: 'NONE',
        transcriptRequestKind: 'NONE',
        requiredEvidence: [],
        recommendationAction: { type: 'NONE', reason: 'NAIVE_RAG baseline.' },
        reason: 'NAIVE_RAG baseline: fixed route, no router.',
        diagnostics: {
          modelRole: 'ROUTER',
          providerStatus: 'NOT_CALLED',
          decisionSource: 'STRUCTURAL',
        },
      };
      const retrievalPlan: RagRetrievalPlan = {
        mode: 'REEL_VECTOR',
        query: state.userMessage,
        queries: [state.userMessage],
        searchLimit: flags.NAIVE_TOP_K,
        rerankLimit: flags.NAIVE_TOP_K,
        shouldRerank: false,
        reason: `NAIVE_RAG baseline: dense top-${flags.NAIVE_TOP_K}.`,
        diagnostics: {
          modelRole: 'RETRIEVAL_PLANNER',
          providerStatus: 'NOT_CALLED',
          decisionSource: 'NOT_REQUIRED',
        },
      };
      const executionContext = this.executionContexts.get(nodeTimings);
      if (executionContext) {
        executionContext.route = route;
        executionContext.retrievalPlan = retrievalPlan;
      }
      return { route, retrievalPlan };
    };
  }

  private createQueryRouterNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      const routed = await this.timed('queryRouterNode', nodeTimings, () =>
        this.queryRouterAgentUseCase.execute({
          message: withRagImageHint(state.userMessage, state.images),
          recentHistory: this.formatRecentHistory(state),
          hasSharedReelContext: state.hasSharedReelContext,
          sharedReelCount: state.accessibleReelIds?.length ?? 0,
          accessibleReelIds: state.accessibleReelIds,
          referentContext: this.buildRouterReferentContext(state),
        }),
      );
      const route = this.searchReelsForPhotoTurn(state, routed);

      this.logger.debug(
        `[RagGraph] route intent=${route.intent} retrieval=${route.needsRetrieval} recommendation=${route.recommendationAction.type}`,
      );
      const executionContext = this.executionContexts.get(nodeTimings);
      if (executionContext) executionContext.route = route;
      this.recordTokenUsage(nodeTimings, route.diagnostics?.semanticCalls);

      return { route };
    };
  }

  /**
   * Velora answers about a photo only to find reels that look like it, so a photo turn the router
   * kept in scope without choosing a search becomes one. The query stays empty on purpose: the
   * recommendation step then builds it from what the photo shows.
   */
  private searchReelsForPhotoTurn(
    state: RagChatWorkflowState,
    route: RagChatRouteDecision,
  ): RagChatRouteDecision {
    if (!state.images?.length || route.recommendationAction.type !== 'NONE') {
      return route;
    }
    // An OFF_TOPIC verdict stands unless the caption itself asks for reels or videos.
    const offTopicButAsksForReels =
      route.intent === 'OFF_TOPIC' &&
      asksForReelsLikePhoto(state.userMessage ?? '');
    if (route.intent !== 'NORMAL_CHAT' && !offTopicButAsksForReels) {
      return route;
    }
    return {
      ...route,
      intent: 'NORMAL_CHAT',
      recommendationAction: {
        type: 'RECOMMEND_REELS',
        query: '',
        minRelevantItems: 1,
        allowPersonalizedFallback: false,
        reason: 'The user attached a photo to find related Velora reels.',
      },
    };
  }

  private createResolveReelContextNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      const sharedReelIds = await this.timed(
        'resolveReelContextNode',
        nodeTimings,
        () =>
          this.contentService.resolveReelContextAccess({
            userId: state.userId,
            conversationId: state.conversationId,
          }),
      );
      let history = [
        ...(state.memory?.olderMessages ?? []),
        ...(state.memory?.recentMessages ?? []),
      ];
      // History from an older conversation-service shows Reels by title only; the titles of this chat's
      // Reels put the ids back, so naming and "the one we were on" still work during a mixed deploy.
      if (sharedReelIds.length > 1 && needsLegacyReelIds(history)) {
        history = attachReelIdsByTitle(
          history,
          await this.contentService.resolveReelContextTitles({
            userId: state.userId,
            conversationId: state.conversationId,
          }),
        );
      }
      const scope = resolveImpliedReelScope({
        accessibleReelIds: sharedReelIds,
        replyToReelId: state.replyToReelId,
        message: state.userMessage,
        history,
      });
      const accessibleReelIds = scope.reelIds;
      if (sharedReelIds.length > 1 && scope.reason !== 'REPLY') {
        const historyReelRefs = history.filter(
          (message) => message.reelId,
        ).length;
        const shareEvents = history.filter(
          (message) => message.eventType === 'REEL_SHARE',
        ).length;
        this.logger.debug(
          `[RagGraph] implied reel scope=${scope.reason} using=${accessibleReelIds.length} of ${sharedReelIds.length} history=${history.length} shareEvents=${shareEvents} historyReelRefs=${historyReelRefs} keys=${Object.keys(history[history.length - 1] ?? {}).join('|')}`,
        );
      }

      const chapterQuestion = await this.resolveChapterQuestion(
        state.userMessage,
        accessibleReelIds,
        state.userId,
      );
      this.markLongRange(
        chapterQuestion ?? state.userMessage,
        accessibleReelIds,
      );

      return {
        accessibleReelIds,
        hasSharedReelContext: accessibleReelIds.length > 0,
        ...(chapterQuestion ? { userMessage: chapterQuestion } : {}),
        ...(scope.title &&
        (scope.reason === 'FOCUS' || scope.reason === 'LATEST_SHARE')
          ? { impliedReelTitle: scope.title }
          : {}),
      };
    };
  }

  /**
   * "What is covered in the part titled X?": X is a chapter the creator listed in the description ("1:05 X"), which
   * is metadata, not speech, so the transcript search cannot find it. With one shared reel the question is rewritten
   * into the time-range summary of that chapter, which the pipeline answers well. Measured on 14 chapter-by-title rows
   * of two chaptered videos: mean 0.15 -> 0.55, judged correct 1 -> 4; 0 of 30 ordinary questions rewritten. On by
   * default; AI_CHAPTER_TITLE_RESOLUTION=false turns it off; any failure leaves the question as it was.
   */
  /**
   * A summary of more than LONG_RANGE_SECONDS of one shared reel does not fit the local model's context; marking the
   * turn makes retrieval read the whole range and sends the turn's structured calls to the remote model, and only has
   * an effect while the remote model is enabled. Measured 2026-11-26 on the 32 time-range rows (with the
   * distinctive-token guard fix): ranges over five minutes mean 0.467 -> 0.677 (judged correct 5 -> 6 of 10), ranges
   * up to five minutes 0.612 -> 0.650. On by default; AI_LONG_RANGE_REMOTE=false turns it off.
   */
  private markLongRange(message: string, accessibleReelIds: string[]): void {
    if (
      this.config.get<string>('AI_LONG_RANGE_REMOTE') === 'false' ||
      accessibleReelIds.length !== 1 ||
      !isTimeRangeSummaryQuestion(message)
    ) {
      return;
    }
    const range = matchTranscriptTimestamp(message);
    if (!range || range[2] === undefined) return;
    const seconds = Number(range[2]) - Number(range[1]);
    if (!(seconds > LONG_RANGE_SECONDS)) return;
    markLongRangeTurn();
    this.logger.debug(`[RagGraph] long-range turn: ${Math.round(seconds)}s`);
  }

  private async resolveChapterQuestion(
    message: string,
    accessibleReelIds: string[],
    userId?: string,
  ): Promise<string | undefined> {
    if (
      this.config.get<string>('AI_CHAPTER_TITLE_RESOLUTION') === 'false' ||
      accessibleReelIds.length !== 1
    ) {
      return undefined;
    }
    try {
      const reelId = accessibleReelIds[0];
      // The description as it is now: a creator who adds chapters after upload edits it in the content service,
      // and the index keeps the copy from indexing time, which is the fallback.
      const [current, document] = await Promise.all([
        userId
          ? this.contentService.getReelDescription(reelId, userId)
          : Promise.resolve(undefined),
        this.reelSemanticIndex?.getReelDocument(reelId).catch((error) => {
          this.logger.warn(
            `Chapter title resolution: indexed reel document unavailable: ${error instanceof Error ? error.message : String(error)}`,
          );
          return undefined;
        }),
      ]);
      const chapters = parseDescriptionChapters(
        current ?? document?.description,
      );
      const durationSec = document?.sourceDurationMs
        ? document.sourceDurationMs / 1000
        : undefined;
      const match = matchChapterTitle(message, chapters, durationSec);
      if (!match) return undefined;
      const rewritten = chapterRangeQuestion(match);
      this.logger.debug(
        `[RagGraph] chapter title resolved: "${match.chapter.title}" ${match.chapter.startSec}-${match.endSec}s`,
      );
      return rewritten;
    } catch (error: unknown) {
      this.logger.warn(
        `Chapter title resolution failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  private createRetrievalPlannerNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      if (!state.route) return {};
      const planningMessage =
        state.retrievalRepairQuery?.trim() ||
        withRagImageHint(state.userMessage, state.images);
      const retrievalPlan = await this.timed(
        'retrievalPlannerNode',
        nodeTimings,
        () =>
          this.planRetrievalUseCase.execute({
            message: planningMessage,
            route: state.route!,
          }),
      );

      this.logger.debug(
        `[RagGraph] retrieval plan mode=${retrievalPlan.mode} queries=${retrievalPlan.queries?.length ?? 0} searchLimit=${retrievalPlan.searchLimit} rerankLimit=${retrievalPlan.rerankLimit}`,
      );
      const executionContext = this.executionContexts.get(nodeTimings);
      if (executionContext) executionContext.retrievalPlan = retrievalPlan;
      this.recordTokenUsage(
        nodeTimings,
        retrievalPlan.diagnostics?.semanticCalls,
      );
      return { retrievalPlan };
    };
  }

  private createRetrievalNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      if (!state.route || !state.retrievalPlan) return {};

      const retrievalExecution =
        state.retrievalExecution ??
        this.createRetrievalExecutionDiagnostics(state.accessibleReelIds);
      let retrievedChunks: TranscriptMatch[];
      try {
        retrievedChunks = await this.timed('retrievalNode', nodeTimings, () =>
          this.retrieveReelEvidenceUseCase.execute({
            userId: state.userId,
            conversationId: state.conversationId,
            route: state.route!,
            plan: state.retrievalPlan!,
            accessibleReelIds: state.accessibleReelIds,
            diagnostics: retrievalExecution,
          }),
        );
      } catch (error: unknown) {
        const executionContext = this.executionContexts.get(nodeTimings);
        if (executionContext) {
          executionContext.retrievalExecution = retrievalExecution;
        }
        throw error;
      }

      this.logger.log(
        `[RagGraph] retrieved=${retrievedChunks.length} retry=${state.retrievalRetryCount}`,
      );
      const executionContext = this.executionContexts.get(nodeTimings);
      if (executionContext) {
        executionContext.retrievalExecution = retrievalExecution;
      }

      return {
        retrievedChunks,
        rerankedChunks: [],
        retrievalExecution,
      };
    };
  }

  private createContextToolAgentNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      if (!this.contextToolAgentUseCase) {
        return {
          memoryReady: true,
          retrievalReady: !state.route?.needsRetrieval,
        };
      }

      const result = await this.timed('contextToolAgentNode', nodeTimings, () =>
        this.contextToolAgentUseCase!.execute(state, {
          observeTool: this.langfuseTracing
            ? async <T>(
                toolName: RagAgentToolName,
                operation: () => Promise<T>,
              ) =>
                this.langfuseTracing!.observe(
                  `tool.${toolName}`,
                  operation,
                  { toolName },
                  'tool',
                )
            : undefined,
        }),
      );
      // An opening-statement question names no time window: pin it to the earliest chunk retrieval returned.
      const retrievalPlan =
        resolveOpeningTranscriptWindow(
          result.retrievalPlan,
          state.route,
          result.rerankedChunks,
        ) ?? result.retrievalPlan;
      const executionContext = this.executionContexts.get(nodeTimings);
      if (executionContext) {
        executionContext.retrievalPlan = retrievalPlan;
        executionContext.retrievalExecution = result.retrievalExecution;
      }

      return {
        retrievedChunks: result.retrievedChunks,
        rerankedChunks: this.guardEvidence(result.rerankedChunks, nodeTimings),
        retrievalPlan,
        retrievalExecution: result.retrievalExecution,
        conversationMemory: result.conversationMemory,
        userMemories: result.userMemories,
        memorySelection: result.memorySelection,
        contextToolExecution: result.contextToolExecution,
        memoryReady: true,
        retrievalReady: !state.route?.needsRetrieval,
      };
    };
  }

  private createNeuralRerankerNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      if (!state.retrievalPlan) return { rerankedChunks: [] };

      const retrievalExecution =
        state.retrievalExecution ??
        this.createRetrievalExecutionDiagnostics(state.accessibleReelIds);
      if (!this.flagsOf(nodeTimings).USE_RERANKER) {
        // The engine then keeps the first rerankLimit chunks in retrieval order; the span says why there is no TEI call.
        this.noteSkipped(
          'neuralRerankerNode',
          'USE_RERANKER=false',
          nodeTimings,
        );
      }
      let rerankedChunks: TranscriptMatch[];
      try {
        rerankedChunks = await this.timed(
          'neuralRerankerNode',
          nodeTimings,
          () =>
            this.rerankRetrievedEvidenceUseCase.execute({
              userMessage: state.userMessage,
              route: state.route!,
              plan: state.retrievalPlan!,
              retrievedChunks: state.retrievedChunks,
              requiredEvidence: state.route?.requiredEvidence,
              diagnostics: retrievalExecution,
            }),
        );
      } catch (error: unknown) {
        this.logger.warn(
          `[RagGraph] neural reranker failed: ${error instanceof Error ? error.message : String(error)}. Falling back to retrieved chunks.`,
        );
        rerankedChunks =
          state.retrievalPlan.requiresReelCoverage === true
            ? preserveReelCoverage(
                state.retrievedChunks,
                state.retrievalPlan.rerankLimit ?? 8,
              )
            : state.retrievedChunks.slice(
                0,
                state.retrievalPlan.rerankLimit ?? 8,
              );
      }

      if (rerankedChunks.length === 0 && state.retrievedChunks.length > 0) {
        rerankedChunks =
          state.retrievalPlan.requiresReelCoverage === true
            ? preserveReelCoverage(
                state.retrievedChunks,
                state.retrievalPlan.rerankLimit ?? 8,
              )
            : state.retrievedChunks.slice(
                0,
                state.retrievalPlan.rerankLimit ?? 8,
              );
      }

      rerankedChunks = this.guardEvidence(rerankedChunks, nodeTimings);
      this.logger.log(`[RagGraph] reranked=${rerankedChunks.length}`);
      const executionContext = this.executionContexts.get(nodeTimings);
      if (executionContext) {
        executionContext.retrievalExecution = retrievalExecution;
      }
      return { rerankedChunks, retrievalExecution };
    };
  }

  private createContextSufficiencyNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      if (!this.flagsOf(nodeTimings).USE_SUFFICIENCY_CHECK) {
        // No verdict: the router treats a missing verdict as "enough" and goes on to the answer.
        await this.skipNode(
          'contextSufficiencyNode',
          'USE_SUFFICIENCY_CHECK=false',
          nodeTimings,
        );
        return {};
      }
      const contextSufficiency = await this.timed(
        'contextSufficiencyNode',
        nodeTimings,
        () => this.checkContextSufficiencyUseCase.execute(state),
      );

      this.logger.debug(
        `[RagGraph] context sufficient=${contextSufficiency.sufficient} action=${contextSufficiency.recommendedAction}`,
      );
      this.recordTokenUsage(
        nodeTimings,
        contextSufficiency.diagnostics?.semanticCalls,
      );

      return { contextSufficiency };
    };
  }

  private createRetrievalRepairNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      const query = await this.timed('retrievalRepairNode', nodeTimings, () =>
        this.rewriteRetrievalQueryUseCase.execute(state),
      );

      this.logger.debug(
        `[RagGraph] retrieval repair retry=${state.retrievalRetryCount + 1} query=${JSON.stringify(query)}`,
      );

      return {
        retrievalRepairQuery: query,
        retrievalPlan: undefined,
        retrievalRetryCount: state.retrievalRetryCount + 1,
        retrievalReady: false,
        retrievedChunks: [],
        rerankedChunks: [],
      };
    };
  }

  /** Every answer path meets here; a question about the conversation adds what the live window cannot show. */
  private createAnswerContextJoinNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      if (!this.recallConversationContextUseCase?.isRecallTurn(state)) {
        return {};
      }
      try {
        return await this.timed('conversationRecallNode', nodeTimings, () =>
          this.recallConversationContextUseCase!.execute(state),
        );
      } catch (error: unknown) {
        this.logger.warn(
          `[RagGraph] conversation recall failed open: ${error instanceof Error ? error.message : String(error)}`,
        );
        return {};
      }
    };
  }

  private createMemoryNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      const route = state.route;

      if (!route) {
        return { memoryReady: true };
      }

      const result = await this.timed('memorySelectorNode', nodeTimings, () =>
        this.memoryAgentUseCase.execute({
          userId: state.userId,
          conversationId: state.conversationId,
          message: boundPromptText(
            state.userMessage,
            readRagPromptBounds(this.config).maxUserMessageChars,
          ),
          route,
          memory: state.memory,
        }),
      );

      return {
        memorySelection: result.selection,
        conversationMemory: result.conversationMemory,
        userMemories: result.userMemories,
        memoryReady: true,
      };
    };
  }

  private createDraftAnswerNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      const groundedRevisionUseCase = this.buildGroundedAnswerRevisionUseCase;
      let groundedRevision: GroundedAnswerRevision | undefined;
      try {
        groundedRevision = groundedRevisionUseCase
          ? this.langfuseTracing
            ? await this.langfuseTracing.observe(
                'answerRevision',
                () => groundedRevisionUseCase.executeWithProvenance(state),
                { source: 'GROUNDED_VERIFIER_REVISION' },
                'chain',
              )
            : await groundedRevisionUseCase.executeWithProvenance(state)
          : undefined;
      } catch (error: unknown) {
        this.logger.warn(
          `[RagGraph] Grounded answer revision failed: ${this.errorMessage(error)}, falling back to draft generation`,
        );
      }
      const groundedAnswer = groundedRevision?.answer;
      let draft: RagDraftAnswer | undefined;
      try {
        draft = groundedAnswer
          ? undefined
          : await this.timed('draftAnswerNode', nodeTimings, () =>
              this.generateDraftAnswerUseCase.execute(state),
            );
      } catch (error: unknown) {
        this.logger.warn(
          `[RagGraph] Draft answer generation failed: ${this.errorMessage(error)}, falling back to no-context answer`,
        );
        const answerFailure =
          error instanceof DraftAnswerGenerationError ? error : undefined;
        const fallbackAnswer = answerFailure
          ? this.createNoContextAnswerUseCase.executeAfterAnswerGenerationFailure(
              state,
            )
          : this.createNoContextAnswerUseCase.execute(state);
        return {
          answer: fallbackAnswer,
          answerClaims: [],
          answerDiagnostics: answerFailure?.diagnostics ?? [],
          ...(answerFailure?.generationEvidence
            ? { generationEvidence: answerFailure.generationEvidence }
            : {}),
          answerGenerationMode: 'FAILURE_FALLBACK',
          answerFallbackReason:
            answerFailure?.fallbackReason ?? 'UNUSABLE_SYNTHESIS',
          citations: [],
          citationCoverage: {
            mode: 'NOT_REQUIRED',
            coverage: 1,
            factualClaimCount: 0,
            supportedClaimCount: 0,
            unsupportedClaims: [],
          },
          verification: {
            passed: true,
            confidence: 1,
            issues: [],
            requiresRevision: false,
            supportedClaimMappings: [],
            contradictions: [],
            diagnostics: {
              providerStatus: 'NOT_CALLED',
              decisionSource: 'NOT_REQUIRED',
              finalPassed: true,
              confidence: 1,
              issues: [],
              requiresRevision: false,
              escalated: false,
              exactProvenance: {
                supported: false,
                supportingEvidenceIndexes: [],
              },
            },
          },
          finalFailureSource: answerFailure?.failureSource ?? 'WORKFLOW',
          draftHistory: [
            ...state.draftHistory,
            {
              revision: state.draftRevision,
              source: state.nextDraftSource,
              answer: fallbackAnswer.slice(0, 1500),
            },
          ].slice(-this.integer('AI_RAG_MAX_ANSWER_REVISIONS', 1, 0, 2) - 1),
          draftRevision: state.draftRevision + 1,
        };
      }
      const answer = groundedAnswer ?? draft!.answer;
      const answerGenerationMode = groundedRevision
        ? 'SYNTHESIZED'
        : (draft!.finalizationMode ?? 'SYNTHESIZED');
      this.recordTokenUsage(
        nodeTimings,
        groundedRevision?.diagnostics ?? draft?.diagnostics,
      );

      return {
        answer,
        finalFailureSource: 'NONE',
        answerClaims: groundedRevision
          ? (groundedRevision.claims ?? [
              {
                claim: groundedRevision.answer,
                evidenceIds: groundedRevision.evidenceIds,
              },
            ])
          : draft!.claims,
        answerDiagnostics: draft?.diagnostics,
        generationEvidence:
          groundedRevision?.generationEvidence ?? draft?.generationEvidence,
        answerGenerationMode,
        answerFallbackReason: groundedRevision
          ? undefined
          : draft!.fallbackReason,
        citations: [],
        citationCoverage: undefined,
        groundedRevision: groundedRevision
          ? {
              evidenceIds: groundedRevision.evidenceIds,
              modelRole: groundedRevision.modelRole,
              diagnostics: groundedRevision.diagnostics,
            }
          : undefined,
        draftHistory: [
          ...state.draftHistory,
          {
            revision: state.draftRevision,
            source: groundedAnswer
              ? 'GROUNDED_VERIFIER_REVISION'
              : state.nextDraftSource,
            answer: answer.slice(0, 1500),
          },
        ].slice(-this.integer('AI_RAG_MAX_ANSWER_REVISIONS', 1, 0, 2) - 1),
        draftRevision: state.draftRevision + 1,
      };
    };
  }

  private createVerifierNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      if (!this.flagsOf(nodeTimings).USE_VERIFIER) {
        await this.skipNode('verifierNode', 'USE_VERIFIER=false', nodeTimings);
        return {
          verification: {
            passed: true,
            confidence: 1,
            issues: [],
            requiresRevision: false,
            answerQualityPassed: true,
            supportedClaimMappings: [],
            contradictions: [],
            diagnostics: {
              providerStatus: 'NOT_CALLED',
              decisionSource: 'NOT_REQUIRED',
              finalPassed: true,
              confidence: 1,
              issues: [],
              requiresRevision: false,
              escalated: false,
              exactProvenance: {
                supported: false,
                supportingEvidenceIndexes: [],
              },
            },
          },
        };
      }
      if (
        state.answerFallbackReason === 'UNUSABLE_SYNTHESIS' &&
        state.verification?.passed
      ) {
        return { verification: state.verification };
      }

      if (this.verificationBudgetExhausted(state)) {
        this.logger.warn(
          '[RagGraph] verification budget exhausted before the verifier ran; returning the draft unverified',
        );
        return { verification: this.budgetAcceptedVerification(undefined) };
      }

      const verification = await this.timed('verifierNode', nodeTimings, () =>
        this.verifierAgentUseCase.execute(state),
      );

      this.logger.debug(
        `[RagGraph] verification passed=${verification.passed} confidence=${verification.confidence.toFixed(2)} revision=${verification.requiresRevision}`,
      );
      this.recordTokenUsage(
        nodeTimings,
        verification.diagnostics?.semanticCalls,
      );

      return { verification };
    };
  }

  /**
   * Past the verification budget a draft that failed verification is returned as it is: the revision and the
   * extractive recovery would each add another model round-trip on an answer that is already late. Citations
   * require `verification.passed`, so the failed result is converted instead of being routed around.
   */
  private createAcceptDraftNode() {
    return (state: RagChatWorkflowState): Partial<RagChatWorkflowState> => {
      this.logger.warn(
        '[RagGraph] verification budget exhausted; accepting the draft without revision',
      );
      return {
        verification: this.budgetAcceptedVerification(state.verification),
      };
    };
  }

  private budgetAcceptedVerification(
    original: RagVerificationResult | undefined,
  ): RagVerificationResult {
    return {
      ...original,
      passed: true,
      confidence: Math.max(original?.confidence ?? 0, 1),
      issues: [
        ...(original?.issues ?? []),
        'Verification time budget exhausted; draft returned without further verification or revision.',
      ],
      answerQualityPassed: true,
      requiresRevision: false,
    };
  }

  /**
   * AI_RAG_VERIFICATION_BUDGET_MS is measured from the start of the workflow. Once it has passed, no further
   * verification or revision round-trips start; the work already running is not interrupted. 0 disables it.
   */
  private verificationBudgetExhausted(state: RagChatWorkflowState): boolean {
    const budgetMs = this.integer(
      'AI_RAG_VERIFICATION_BUDGET_MS',
      45_000,
      0,
      600_000,
    );
    return (
      budgetMs > 0 &&
      state.workflowStartedAt !== undefined &&
      Date.now() - state.workflowStartedAt >= budgetMs
    );
  }

  private createPrepareAnswerRevisionNode() {
    return (state: RagChatWorkflowState): Partial<RagChatWorkflowState> => {
      const revision = () => ({
        retryCount: state.retryCount + 1,
        nextDraftSource: 'VERIFIER_REVISION' as const,
        citations: [],
        citationCoverage: undefined,
        citationDiagnostics: undefined,
      });
      return (
        this.langfuseTracing?.observeSync(
          'answerRevision',
          revision,
          {
            source: 'VERIFIER_REVISION',
          },
          'chain',
        ) ?? revision()
      );
    };
  }

  private createCitationNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      const assessment = await this.timed('citationNode', nodeTimings, () =>
        this.buildRagCitationsUseCase.execute(state),
      );
      this.recordTokenUsage(
        nodeTimings,
        assessment.coverage.diagnostics?.semanticCalls,
      );

      return {
        citations: assessment.citations,
        citationCoverage: assessment.coverage,
        citationDiagnostics: assessment.coverage.diagnostics,
        citationAttempts: [
          ...state.citationAttempts,
          {
            attempt: state.citationAttempts.length,
            decisionSource:
              assessment.coverage.diagnostics?.decisionSource ??
              assessment.coverage.mode,
            coverage: assessment.coverage.coverage,
            selectedEvidenceIds:
              assessment.coverage.diagnostics?.selectedEvidenceIds ?? [],
            deterministicSupportingEvidenceIds:
              assessment.coverage.diagnostics
                ?.deterministicSupportingEvidenceIds ?? [],
            selectedEvidenceMappings:
              assessment.coverage.diagnostics?.selectedEvidenceMappings ?? [],
            providerStatus: assessment.coverage.diagnostics?.providerStatus,
            model: assessment.coverage.diagnostics?.model,
            semanticCalls: assessment.coverage.diagnostics?.semanticCalls ?? [],
            errorCode: assessment.coverage.diagnostics?.errorCode,
            providerCategory: assessment.coverage.diagnostics?.providerCategory,
          },
        ].slice(-this.integer('AI_RAG_MAX_CITATION_REVISIONS', 1, 0, 2) - 1),
      };
    };
  }

  private createCitationCoverageGateNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      await this.timed('citationCoverageGateNode', nodeTimings, () => {
        const coverage = state.citationCoverage;
        this.logger.debug(
          `[RagGraph] citation coverage mode=${coverage?.mode ?? 'NONE'} coverage=${coverage?.coverage ?? 1} claims=${coverage?.supportedClaimCount ?? 0}/${coverage?.factualClaimCount ?? 0}`,
        );
        return Promise.resolve();
      });
      return {};
    };
  }

  private createPrepareCitationRevisionNode() {
    return (state: RagChatWorkflowState): Partial<RagChatWorkflowState> => {
      const revision = () => {
        const unsupported = state.citationCoverage?.unsupportedClaims ?? [];
        const detail = unsupported.length
          ? ` Unsupported claims: ${unsupported.join(' | ')}`
          : '';

        return {
          citationRetryCount: state.citationRetryCount + 1,
          nextDraftSource: 'CITATION_REVISION' as const,
          citations: [],
          citationCoverage: undefined,
          verification: {
            passed: false,
            confidence: state.citationCoverage?.coverage ?? 0,
            issues: ['Citation coverage is below the production threshold.'],
            requiresRevision: true,
            revisedInstruction: `Remove, qualify, or rewrite factual reel claims that are not directly supported by the supplied grounded evidence. Do not add new facts.${detail}`,
          },
        };
      };
      return (
        this.langfuseTracing?.observeSync(
          'citationRevision',
          revision,
          {
            source: 'CITATION_REVISION',
          },
          'chain',
        ) ?? revision()
      );
    };
  }

  private createVerificationFailureNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      const failedVerification = state.verification;
      const verifierUnavailable =
        failedVerification?.diagnostics?.providerStatus === 'ERROR';
      const verifierFalseNegativeCandidate =
        failedVerification?.diagnostics?.providerStatus === 'SUCCESS' &&
        failedVerification.passed === false &&
        (failedVerification.issues?.length ?? 0) === 0 &&
        (failedVerification.contradictions?.length ?? 0) === 0 &&
        (failedVerification.supportedClaimMappings?.some(
          (mapping) => mapping.evidenceIds.length > 0,
        ) ??
          false);
      const verifierConfidenceThreshold = this.number(
        'AI_RAG_VERIFIER_MIN_CONFIDENCE',
        0.65,
        0,
        1,
      );
      const verifierLowConfidenceCandidate =
        state.contextSufficiency?.sufficient === true &&
        failedVerification?.diagnostics?.providerStatus === 'SUCCESS' &&
        failedVerification.passed === true &&
        failedVerification.confidence < verifierConfidenceThreshold &&
        (failedVerification.issues?.length ?? 0) === 0 &&
        (failedVerification.contradictions?.length ?? 0) === 0 &&
        (failedVerification.supportedClaimMappings?.some(
          (mapping) => mapping.evidenceIds.length > 0,
        ) ??
          false);
      const extractiveAnswerHasLocalProvenance =
        failedVerification?.diagnostics?.providerStatus === 'SUCCESS' &&
        failedVerification.passed === false &&
        (failedVerification.issues?.length ?? 0) === 0 &&
        (failedVerification.contradictions?.length ?? 0) === 0 &&
        [
          'EXTRACTIVE_TRANSCRIPT_FALLBACK',
          'EXTRACTIVE_EVIDENCE_FALLBACK',
        ].includes(state.answerGenerationMode ?? '') &&
        (state.answerClaims?.some((claim) =>
          claim.evidenceIds.some((evidenceId) => /^e\d+$/.test(evidenceId)),
        ) ??
          false);
      const isMetadataQuestion =
        state.route?.reelQuestionType === 'REEL_METADATA';
      const citationThreshold = this.number(
        'AI_RAG_CITATION_COVERAGE_THRESHOLD',
        1,
        0,
        1,
      );
      const sufficientContext = state.contextSufficiency?.sufficient === true;
      const citationCoverageFailed =
        sufficientContext &&
        state.citationCoverage?.mode !== undefined &&
        state.citationCoverage.mode !== 'NOT_REQUIRED' &&
        state.citationCoverage.coverage < citationThreshold;
      const answerGenerationFailedWithSufficientContext =
        sufficientContext && state.answerGenerationMode === 'FAILURE_FALLBACK';
      const verifierRecoveryEligible =
        failedVerification !== undefined &&
        (verifierUnavailable ||
          verifierFalseNegativeCandidate ||
          verifierLowConfidenceCandidate ||
          extractiveAnswerHasLocalProvenance ||
          isMetadataQuestion);
      if (
        state.route?.intent === 'REEL_VIDEO_QUESTION' &&
        (verifierRecoveryEligible ||
          citationCoverageFailed ||
          answerGenerationFailedWithSufficientContext)
      ) {
        const fallback =
          this.langfuseTracing?.observeSync(
            'fallback',
            () =>
              this.generateDraftAnswerUseCase.buildExtractiveFallback(
                state,
                'UNUSABLE_SYNTHESIS',
              ),
            { reason: 'UNUSABLE_SYNTHESIS' },
            'chain',
          ) ??
          this.generateDraftAnswerUseCase.buildExtractiveFallback(
            state,
            'UNUSABLE_SYNTHESIS',
          );
        if (fallback) {
          const supportingEvidenceIndexes = [
            ...new Set(
              fallback.claims.flatMap((claim) =>
                claim.evidenceIds.flatMap((evidenceId) => {
                  const match = /^e(\d+)$/.exec(evidenceId);
                  return match ? [Number(match[1])] : [];
                }),
              ),
            ),
          ];
          const recoveryReason = verifierUnavailable
            ? 'Semantic verifier unavailable; recovered with an exact extractive evidence fallback.'
            : verifierLowConfidenceCandidate
              ? 'Semantic verification confidence was below threshold; recovered with an exact extractive evidence fallback.'
              : citationCoverageFailed
                ? 'Citation coverage remained below threshold; recovered with an exact extractive evidence fallback.'
                : answerGenerationFailedWithSufficientContext
                  ? 'Answer generation failed despite sufficient context; recovered with an exact extractive evidence fallback.'
                  : 'Semantic verifier returned an unexplained rejection; recovered with an exact extractive evidence fallback.';
          const verification: RagVerificationResult = {
            passed: true,
            confidence: 1,
            issues: [recoveryReason],
            answerQualityPassed: true,
            answerQualityIssues: [],
            requiresRevision: false,
            supportedClaimMappings: fallback.claims,
            contradictions: [],
            diagnostics: {
              ...(failedVerification?.diagnostics ?? {}),
              providerStatus: verifierUnavailable
                ? 'ERROR'
                : (failedVerification?.diagnostics?.providerStatus ??
                  'NOT_CALLED'),
              decisionSource: 'EXACT_PROVENANCE' as const,
              finalPassed: true,
              confidence: 1,
              issues: [],
              answerQualityPassed: true,
              answerQualityIssues: [],
              requiresRevision: false,
              supportedClaimMappings: fallback.claims,
              contradictions: [],
              exactProvenance: {
                supported: true,
                supportingEvidenceIndexes,
              },
            },
          };
          const recoveredState: RagChatWorkflowState = {
            ...state,
            answer: fallback.answer,
            answerClaims: fallback.claims,
            generationEvidence:
              fallback.generationEvidence ?? state.generationEvidence,
            answerGenerationMode: fallback.finalizationMode,
            answerFallbackReason: fallback.fallbackReason,
            verification,
          };
          const assessment = this.langfuseTracing
            ? await this.langfuseTracing.observe(
                'fallbackCitation',
                () => this.buildRagCitationsUseCase.execute(recoveredState),
                { source: fallback.finalizationMode },
                'chain',
              )
            : await this.buildRagCitationsUseCase.execute(recoveredState);
          this.recordTokenUsage(
            nodeTimings,
            assessment.coverage.diagnostics?.semanticCalls,
          );
          if (assessment.coverage.coverage >= citationThreshold) {
            const citationDiagnostics = assessment.coverage.diagnostics;
            return {
              answer: fallback.answer,
              answerClaims: fallback.claims,
              answerGenerationMode: fallback.finalizationMode,
              answerFallbackReason: fallback.fallbackReason,
              generationEvidence:
                fallback.generationEvidence ?? state.generationEvidence,
              verification,
              citations: assessment.citations,
              citationCoverage: assessment.coverage,
              citationDiagnostics,
              citationAttempts: [
                ...state.citationAttempts,
                {
                  attempt: state.citationAttempts.length,
                  decisionSource:
                    citationDiagnostics?.decisionSource ??
                    assessment.coverage.mode,
                  coverage: assessment.coverage.coverage,
                  selectedEvidenceIds:
                    citationDiagnostics?.selectedEvidenceIds ?? [],
                  deterministicSupportingEvidenceIds:
                    citationDiagnostics?.deterministicSupportingEvidenceIds ??
                    [],
                  selectedEvidenceMappings:
                    citationDiagnostics?.selectedEvidenceMappings ?? [],
                  providerStatus: citationDiagnostics?.providerStatus,
                  model: citationDiagnostics?.model,
                  semanticCalls: citationDiagnostics?.semanticCalls ?? [],
                  errorCode: citationDiagnostics?.errorCode,
                  providerCategory: citationDiagnostics?.providerCategory,
                },
              ],
              finalFailureSource: 'NONE',
            };
          }
        }
      }

      const fallbackAnswer =
        state.route?.intent === 'TASK_ACTION_REQUEST' ||
        state.route?.intent === 'NORMAL_CHAT'
          ? this.createNoContextAnswerUseCase.executeAfterAnswerGenerationFailure(
              state,
            )
          : state.route?.intent === 'REEL_VIDEO_QUESTION'
            ? 'I do not have enough verified shared reel evidence to answer that reliably.'
            : state.route?.intent === 'CONVERSATION_MEMORY_QUESTION'
              ? state.recallQuote
                ? formatRecallQuote(state.recallQuote)
                : 'I could not find that in our conversation.'
              : state.route?.intent === 'USER_MEMORY_QUESTION'
                ? state.recallQuote
                  ? formatRecallQuote(state.recallQuote)
                  : 'I do not have that saved about you.'
                : 'I could not verify that answer reliably from the available context.';

      return {
        answer: fallbackAnswer,
        citations: [],
        citationCoverage: state.citationCoverage ?? {
          mode: 'NOT_REQUIRED',
          coverage: 1,
          factualClaimCount: 0,
          supportedClaimCount: 0,
          unsupportedClaims: [],
        },
        finalFailureSource: state.citationCoverage ? 'CITATION' : 'VERIFIER',
      };
    };
  }

  private createFinalAnswerNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      const answer = await this.timed('finalAnswerNode', nodeTimings, () =>
        this.streamFinalAnswerUseCase.execute(state),
      );

      return {
        answer,
        finalFailureSource:
          state.finalFailureSource === 'UNKNOWN'
            ? 'NONE'
            : state.finalFailureSource,
      };
    };
  }

  private createNoContextAnswerNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      const answer = await this.timed('noContextAnswerNode', nodeTimings, () =>
        Promise.resolve(this.createNoContextAnswerUseCase.execute(state)),
      );

      return {
        answer,
        citations: [],
        citationCoverage: {
          mode: 'NOT_REQUIRED',
          coverage: 1,
          factualClaimCount: 0,
          supportedClaimCount: 0,
          unsupportedClaims: [],
        },
        // Turning an off-topic message away is the intended outcome, not a missing-context failure.
        finalFailureSource:
          state.route?.intent === 'OFF_TOPIC' ? 'NONE' : 'NO_CONTEXT',
      };
    };
  }

  private createRetrievalExecutionDiagnostics(
    accessibleReelIds?: string[],
  ): RagRetrievalExecutionDiagnostics {
    return {
      accessibleReelCount: accessibleReelIds?.length ?? 0,
      accessibleReelIds: accessibleReelIds?.slice(0, 32) ?? [],
      accessibleReelIdsTruncated: (accessibleReelIds?.length ?? 0) > 32,
      queryCount: 0,
      queries: [],
      retrievedCount: 0,
      rerankedCount: 0,
    };
  }

  private createReelRecommendationNode(nodeTimings: Record<string, number>) {
    return async (
      state: RagChatWorkflowState,
    ): Promise<Partial<RagChatWorkflowState>> => {
      const action = state.route?.recommendationAction;

      if (!action || action.type === 'NONE') {
        return {
          recommendedReels: [],
          suggestedQueries: [],
        };
      }

      if (action.type === 'SUGGEST_QUERIES') {
        const suggestedQueries = (action.suggestedQueries ?? [])
          .map((query) => query.replace(/\s+/g, ' ').trim())
          .filter(Boolean);
        return {
          answer: suggestedQueries.length
            ? 'Here are a few searches you can try:\n' +
              suggestedQueries.map((query) => '- ' + query).join('\n')
            : 'What topic would you like me to search for?',
          recommendedReels: [],
          suggestedQueries,
        };
      }

      const query =
        action.query?.trim() ||
        buildRagImageSearchQuery(state.images) ||
        state.userMessage.trim();

      try {
        const recommendedReels = await this.timed(
          'reelRecommendationNode',
          nodeTimings,
          async () => {
            const searchResults = query
              ? await this.contentService.searchPublicReels({
                  query,
                  viewerId: state.userId,
                  limit: 8,
                })
              : [];

            const uniqueSearchResults =
              this.dedupeRecommendedReels(searchResults);

            if (
              uniqueSearchResults.length >= action.minRelevantItems ||
              !action.allowPersonalizedFallback
            ) {
              return uniqueSearchResults.slice(0, 8);
            }

            const fallback = await this.contentService.getRecommendedReels({
              viewerId: state.userId,
              limit: 8,
            });

            return this.dedupeRecommendedReels([
              ...uniqueSearchResults,
              ...fallback,
            ]).slice(0, 8);
          },
        );

        const topic = action.query?.replace(/\s+/g, ' ').trim();
        const topicLabel = topic && topic.length <= 60 ? `"${topic}"` : '';
        // The reel cards already show the titles, so the text stays a short lead-in.
        const answer = recommendedReels.length
          ? topicLabel
            ? `Here are some reels for ${topicLabel}:`
            : 'Here are some reels you might like:'
          : "I couldn't find any reels for that. Try a different title or topic?";

        return { answer, recommendedReels, suggestedQueries: [] };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `[RagGraph] recommendation branch failed open: ${message}`,
        );
        return {
          answer:
            'Something went wrong while searching reels. Please try again.',
          recommendedReels: [],
          suggestedQueries: [],
        };
      }
    };
  }

  private dedupeRecommendedReels(
    reels: NonNullable<RagChatWorkflowState['recommendedReels']>,
  ): NonNullable<RagChatWorkflowState['recommendedReels']> {
    const map = new Map<string, (typeof reels)[number]>();

    for (const reel of reels) {
      if (!reel?.id || map.has(reel.id)) {
        continue;
      }

      map.set(reel.id, reel);
    }

    return [...map.values()];
  }

  private routesAfterQueryRouter = (
    state: RagChatWorkflowState,
  ): Array<
    | 'retrievalPlannerNode'
    | 'memorySelectorNode'
    | 'contextToolAgentNode'
    | 'reelRecommendationNode'
    | 'noContextAnswerNode'
  > => {
    if (state.route?.recommendationAction.type !== 'NONE') {
      return ['reelRecommendationNode'];
    }
    if (
      state.route?.intent === 'OFF_TOPIC' ||
      state.route?.reelQuestionType === 'AMBIGUOUS_REEL_REFERENCE'
    ) {
      return ['noContextAnswerNode'];
    }

    const destinations: Array<
      | 'retrievalPlannerNode'
      | 'memorySelectorNode'
      | 'contextToolAgentNode'
      | 'reelRecommendationNode'
    > = [];

    if (this.contextToolAgentEnabled()) {
      destinations.push('contextToolAgentNode');
    } else {
      destinations.push('memorySelectorNode');
      if (state.route?.needsRetrieval) {
        destinations.push('retrievalPlannerNode');
      }
    }
    if (state.route?.recommendationAction.type !== 'NONE') {
      destinations.push('reelRecommendationNode');
    }

    return destinations;
  };

  private routeAfterRetrievalRepair = ():
    | 'retrievalPlannerNode'
    | 'contextToolAgentNode' =>
    this.contextToolAgentEnabled()
      ? 'contextToolAgentNode'
      : 'retrievalPlannerNode';

  private contextToolAgentEnabled(): boolean {
    return (
      Boolean(this.contextToolAgentUseCase) &&
      this.config
        .get<string>('RAG_CONTEXT_TOOL_AGENT_ENABLED')
        ?.trim()
        .toLowerCase() === 'true'
    );
  }

  private routeAfterContextSufficiency = (
    state: RagChatWorkflowState,
  ):
    | 'markRetrievalReadyNode'
    | 'retrievalRepairNode'
    | 'noContextAnswerNode' => {
    const context = state.contextSufficiency;
    if (!context) return 'markRetrievalReadyNode';

    if (allowsGroundedGeneration(context, state.route)) {
      return 'markRetrievalReadyNode';
    }

    if (
      context.recommendedAction === 'REWRITE_AND_RETRY' &&
      state.retrievalRetryCount <
        this.integer('AI_RAG_MAX_RETRIEVAL_RETRIES', 1, 0, 2)
    ) {
      return 'retrievalRepairNode';
    }

    return 'noContextAnswerNode';
  };

  private routeAfterContextJoin = (
    state: RagChatWorkflowState,
  ): 'draftAnswerNode' | typeof END => {
    const memoryReady = state.memoryReady === true;
    const retrievalReady =
      !state.route?.needsRetrieval || state.retrievalReady === true;
    return memoryReady && retrievalReady ? 'draftAnswerNode' : END;
  };

  private routeAfterVerifier = (
    state: RagChatWorkflowState,
  ):
    | 'citationNode'
    | 'acceptDraftNode'
    | 'prepareAnswerRevisionNode'
    | 'verificationFailureNode' => {
    const minimumConfidence = this.number(
      'AI_RAG_VERIFIER_MIN_CONFIDENCE',
      0.65,
      0,
      1,
    );
    if (this.verificationBudgetExhausted(state)) {
      return state.verification?.passed &&
        state.verification.confidence >= minimumConfidence
        ? 'citationNode'
        : 'acceptDraftNode';
    }
    if (
      state.verification?.passed &&
      state.verification.answerQualityPassed === false
    ) {
      if (
        state.verification.requiresRevision &&
        state.retryCount < this.integer('AI_RAG_MAX_ANSWER_REVISIONS', 1, 0, 2)
      ) {
        return 'prepareAnswerRevisionNode';
      }
      if (state.verification.confidence >= minimumConfidence) {
        return 'citationNode';
      }
      return 'verificationFailureNode';
    }

    if (
      state.verification?.passed &&
      state.verification.confidence >= minimumConfidence
    ) {
      return 'citationNode';
    }

    if (
      state.verification?.requiresRevision &&
      state.retryCount < this.integer('AI_RAG_MAX_ANSWER_REVISIONS', 1, 0, 2)
    ) {
      return 'prepareAnswerRevisionNode';
    }

    return 'verificationFailureNode';
  };

  private routeAfterCitationCoverage = (
    state: RagChatWorkflowState,
  ):
    | 'finalAnswerNode'
    | 'prepareCitationRevisionNode'
    | 'verificationFailureNode' => {
    const coverage = state.citationCoverage;
    if (!coverage || coverage.mode === 'NOT_REQUIRED') {
      return 'finalAnswerNode';
    }

    if (coverage.mode === 'LLM' && coverage.factualClaimCount === 0)
      return 'finalAnswerNode';

    const threshold = this.number(
      'AI_RAG_CITATION_COVERAGE_THRESHOLD',
      1,
      0,
      1,
    );
    if (coverage.coverage >= threshold) return 'finalAnswerNode';
    if (this.verificationBudgetExhausted(state)) return 'finalAnswerNode';

    if (
      state.citationRetryCount <
      this.integer('AI_RAG_MAX_CITATION_REVISIONS', 1, 0, 2)
    ) {
      return 'prepareCitationRevisionNode';
    }

    return 'verificationFailureNode';
  };

  private async timed<T>(
    label: string,
    nodeTimings: Record<string, number>,
    fn: () => Promise<T>,
  ): Promise<T> {
    const startedAt = Date.now();
    const executionContext = this.executionContexts.get(nodeTimings);
    let completed = false;

    const run = async (): Promise<T> => {
      try {
        const result = await fn();
        completed = true;
        return result;
      } finally {
        const duration = Date.now() - startedAt;
        nodeTimings[label] = (nodeTimings[label] ?? 0) + duration;
        if (!completed && executionContext) {
          executionContext.failedNode = label;
        }

        this.logger.debug(`[RagGraphTiming] ${label}=${duration}ms`);
      }
    };

    const skippedBy = executionContext?.skipReasons.get(label);
    return this.langfuseTracing
      ? this.langfuseTracing.observe(
          label,
          run,
          { node: label, ...(skippedBy ? { skippedBy } : {}) },
          this.langfuseObservationType(label),
        )
      : run();
  }

  private flagsOf(nodeTimings: Record<string, number>): RagExperimentFlags {
    return (
      this.executionContexts.get(nodeTimings)?.flags ??
      DEFAULT_RAG_EXPERIMENT_FLAGS
    );
  }

  /** Records that a step was skipped (or partly skipped) because of a component flag. */
  private noteSkipped(
    label: string,
    reason: string,
    nodeTimings: Record<string, number>,
  ): void {
    const context = this.executionContexts.get(nodeTimings);
    if (!context) return;
    // In the naive baseline the cause is the baseline itself, not the individual flag it folds in.
    const why = context.flags.NAIVE_RAG ? 'NAIVE_RAG=true' : reason;
    if (!context.skippedNodes.includes(label)) {
      context.skippedNodes.push(label);
      this.logger.log(`[RagGraph] ${label} skipped by ${why}`);
    }
    context.skipReasons.set(label, why);
  }

  /** A step that does not run at all: it still gets a span, marked skipped, so a trace shows the gap on purpose. */
  private async skipNode(
    label: string,
    reason: string,
    nodeTimings: Record<string, number>,
  ): Promise<void> {
    this.noteSkipped(label, reason, nodeTimings);
    await this.langfuseTracing?.observe(
      label,
      () => Promise.resolve({ status: 'SKIPPED' }),
      {
        node: label,
        skipped: true,
        skippedBy:
          this.executionContexts.get(nodeTimings)?.skipReasons.get(label) ??
          reason,
      },
      this.langfuseObservationType(label),
    );
  }

  private langfuseObservationType(
    label: string,
  ): import('@langfuse/tracing').LangfuseObservationType {
    if (label.includes('retrieval')) return 'retriever';
    if (label === 'verifierNode') return 'evaluator';
    if (label === 'citationCoverageGateNode') return 'guardrail';
    return 'chain';
  }

  private failureSource(
    error: unknown,
  ): RagChatWorkflowState['finalFailureSource'] {
    const errorCode = this.errorString(error, 'code');
    return errorCode === 'ROUTER_UNAVAILABLE' ||
      errorCode?.startsWith('STRUCTURED_COMPLETION_')
      ? 'PROVIDER_ERROR'
      : 'WORKFLOW';
  }

  private buildFailureDiagnostics(
    error: unknown,
    failedNode?: string,
  ): NonNullable<RagChatWorkflowState['failureDiagnostics']> {
    const record = this.errorRecord(error);
    const errorCode = this.errorString(error, 'code');
    const causeCode = this.errorString(error, 'causeCode');
    const semanticInconsistencyType = this.semanticInconsistencyType(
      record.semanticInconsistencyType,
    );
    const semanticInconsistencyDetails = this.safeSemanticInconsistencyDetails(
      record.semanticInconsistencyDetails,
    );
    const semanticCalls = Array.isArray(record.semanticCalls)
      ? record.semanticCalls
          .map((call) => this.toPersistedStructuredDiagnostic(call))
          .filter(
            (call): call is RagStructuredCallFailureDiagnostic =>
              call !== undefined,
          )
      : [];

    return {
      failedNode: failedNode ?? 'UNKNOWN',
      errorName: error instanceof Error ? error.name : 'UnknownError',
      ...(errorCode ? { errorCode } : {}),
      ...(causeCode ? { causeCode } : {}),
      ...(semanticInconsistencyType ? { semanticInconsistencyType } : {}),
      ...(semanticInconsistencyDetails ? { semanticInconsistencyDetails } : {}),
      ...(semanticCalls.length > 0 ? { semanticCalls } : {}),
    };
  }

  private semanticInconsistencyType(
    value: unknown,
  ): RagRouterSemanticInconsistencyType | undefined {
    return this.canonicalSemanticEnum(value, [
      'INVALID_INTENT',
      'INVALID_REFERENCE_TARGET',
      'INTENT_REFERENCE_MISMATCH',
      'SHARED_REEL_CONTEXT_UNAVAILABLE',
      'INTENT_REEL_TYPE_MISMATCH',
      'REQUIRED_EVIDENCE_MISMATCH',
      'INVALID_RECOMMENDATION_ACTION',
      'RECOMMENDATION_INTENT_MISMATCH',
      'RECOMMENDATION_PAYLOAD_MISMATCH',
    ] as const);
  }

  private safeSemanticInconsistencyDetails(
    value: unknown,
  ): RagRouterSemanticInconsistencyDetails | undefined {
    const record = this.asRecord(value);
    const details: RagRouterSemanticInconsistencyDetails = {};
    const actualIntent = this.canonicalSemanticEnum(record.actualIntent, [
      'NORMAL_CHAT',
      'OFF_TOPIC',
      'REEL_VIDEO_QUESTION',
      'CONVERSATION_MEMORY_QUESTION',
      'USER_MEMORY_QUESTION',
      'TASK_ACTION_REQUEST',
    ] as const);
    const actualReferenceTarget = this.canonicalSemanticEnum(
      record.actualReferenceTarget,
      ['NONE', 'SHARED_REEL', 'CONVERSATION', 'USER_MEMORY'] as const,
    );
    const expectedReferenceTarget = this.canonicalSemanticEnum(
      record.expectedReferenceTarget,
      ['NONE', 'SHARED_REEL', 'CONVERSATION', 'USER_MEMORY'] as const,
    );
    const actualReelQuestionType = this.canonicalSemanticEnum(
      record.actualReelQuestionType,
      [
        'NONE',
        'TRANSCRIPT_CONTENT',
        'VISUAL_CONTENT',
        'AUDIO_CONTENT',
        'MULTIMODAL_CONTENT',
        'GENERAL_REEL_SUMMARY',
        'REEL_METADATA',
        'AMBIGUOUS_REEL_REFERENCE',
      ] as const,
    );
    const expectedReelQuestionType = this.canonicalSemanticEnum(
      record.expectedReelQuestionType,
      [
        'NONE',
        'TRANSCRIPT_CONTENT',
        'VISUAL_CONTENT',
        'AUDIO_CONTENT',
        'MULTIMODAL_CONTENT',
        'GENERAL_REEL_SUMMARY',
        'REEL_METADATA',
        'AMBIGUOUS_REEL_REFERENCE',
      ] as const,
    );
    const recommendationActionType = this.canonicalSemanticEnum(
      record.recommendationActionType,
      ['NONE', 'RECOMMEND_REELS', 'SUGGEST_QUERIES'] as const,
    );
    const actualEvidence = this.canonicalEvidence(record.actualEvidence);
    const expectedEvidence = this.canonicalEvidence(record.expectedEvidence);

    if (actualIntent) details.actualIntent = actualIntent;
    if (actualReferenceTarget)
      details.actualReferenceTarget = actualReferenceTarget;
    if (expectedReferenceTarget)
      details.expectedReferenceTarget = expectedReferenceTarget;
    if (actualReelQuestionType)
      details.actualReelQuestionType = actualReelQuestionType;
    if (expectedReelQuestionType)
      details.expectedReelQuestionType = expectedReelQuestionType;
    if (actualEvidence) details.actualEvidence = actualEvidence;
    if (expectedEvidence) details.expectedEvidence = expectedEvidence;
    if (recommendationActionType)
      details.recommendationActionType = recommendationActionType;

    return Object.keys(details).length > 0 ? details : undefined;
  }

  private canonicalEvidence(value: unknown): RagRequiredEvidence[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const values = [
      'NONE',
      'TRANSCRIPT',
      'VISUAL',
      'AUDIO',
      'METADATA',
      'CONVERSATION_MEMORY',
      'USER_MEMORY',
    ] as const;
    const normalized = value.filter((item): item is RagRequiredEvidence =>
      Boolean(this.canonicalSemanticEnum(item, values)),
    );
    return normalized.length === value.length ? normalized : undefined;
  }

  private canonicalSemanticEnum<T extends string>(
    value: unknown,
    values: readonly T[],
  ): T | undefined {
    return typeof value === 'string' && values.includes(value as T)
      ? (value as T)
      : undefined;
  }

  private toPersistedStructuredDiagnostic(
    value: unknown,
  ): RagStructuredCallFailureDiagnostic | undefined {
    const record = this.asRecord(value);
    if (
      typeof record.model !== 'string' ||
      !this.isStructuredProviderStatus(record.providerStatus) ||
      typeof record.latencyMs !== 'number' ||
      typeof record.configuredTimeoutMs !== 'number' ||
      typeof record.configuredMaxCompletionTokens !== 'number' ||
      typeof record.attempt !== 'number'
    ) {
      return undefined;
    }

    const diagnostic: RagStructuredCallFailureDiagnostic = {
      model: record.model,
      providerStatus: record.providerStatus,
      latencyMs: record.latencyMs,
      configuredTimeoutMs: record.configuredTimeoutMs,
      configuredMaxCompletionTokens: record.configuredMaxCompletionTokens,
      attempt: record.attempt,
      ...(this.optionalString(record.modelRole)
        ? { modelRole: this.optionalString(record.modelRole) }
        : {}),
      ...(this.optionalString(record.finishReason)
        ? { finishReason: this.optionalString(record.finishReason) }
        : {}),
      ...(this.optionalString(record.endpointContract)
        ? { endpointContract: this.optionalString(record.endpointContract) }
        : {}),
      ...(this.structuredJsonType(record.responseContentType)
        ? {
            responseContentType: this.structuredJsonType(
              record.responseContentType,
            ),
          }
        : {}),
      ...(typeof record.contentPresent === 'boolean'
        ? { contentPresent: record.contentPresent }
        : {}),
      ...(typeof record.toolCallsPresent === 'boolean'
        ? { toolCallsPresent: record.toolCallsPresent }
        : {}),
      ...(this.optionalString(record.errorCode)
        ? { errorCode: this.optionalString(record.errorCode) }
        : {}),
      ...(typeof record.providerCode === 'number' ||
      typeof record.providerCode === 'string'
        ? { providerCode: record.providerCode }
        : {}),
      ...(this.structuredProviderCategory(record.providerCategory)
        ? {
            providerCategory: this.structuredProviderCategory(
              record.providerCategory,
            ),
          }
        : {}),
      ...(typeof record.retryAfterMs === 'number'
        ? { retryAfterMs: record.retryAfterMs }
        : {}),
      ...(this.safeRateLimit(record.rateLimit)
        ? { rateLimit: this.safeRateLimit(record.rateLimit) }
        : {}),
      ...(typeof record.transient === 'boolean'
        ? { transient: record.transient }
        : {}),
      ...(this.optionalString(record.networkErrorName)
        ? { networkErrorName: this.optionalString(record.networkErrorName) }
        : {}),
      ...(this.optionalString(record.networkErrorCode)
        ? { networkErrorCode: this.optionalString(record.networkErrorCode) }
        : {}),
      ...(this.optionalString(record.networkErrorSyscall)
        ? {
            networkErrorSyscall: this.optionalString(
              record.networkErrorSyscall,
            ),
          }
        : {}),
      ...(this.optionalString(record.schemaPath)
        ? { schemaPath: this.optionalString(record.schemaPath) }
        : {}),
      ...(this.optionalString(record.schemaConstraint)
        ? { schemaConstraint: this.optionalString(record.schemaConstraint) }
        : {}),
      ...(this.optionalString(record.schemaVersion)
        ? { schemaVersion: this.optionalString(record.schemaVersion) }
        : {}),
      ...(this.structuredJsonType(record.expectedType)
        ? { expectedType: this.structuredJsonType(record.expectedType) }
        : {}),
      ...(this.structuredJsonType(record.actualJsonType)
        ? { actualJsonType: this.structuredJsonType(record.actualJsonType) }
        : {}),
      ...(this.safeUsage(record.usage)
        ? { usage: this.safeUsage(record.usage) }
        : {}),
    };

    return diagnostic;
  }

  private safeUsage(value: unknown):
    | {
        inputTokens?: number;
        outputTokens?: number;
        totalTokens?: number;
        reasoningTokens?: number;
      }
    | undefined {
    const record = this.asRecord(value);
    const usage = Object.fromEntries(
      Object.entries({
        inputTokens: record.inputTokens,
        outputTokens: record.outputTokens,
        totalTokens: record.totalTokens,
        reasoningTokens: record.reasoningTokens,
      }).filter(([, item]) => typeof item === 'number'),
    );
    return Object.keys(usage).length > 0 ? usage : undefined;
  }

  private safeRateLimit(
    value: unknown,
  ): RagStructuredCallFailureDiagnostic['rateLimit'] | undefined {
    const record = this.asRecord(value);
    const keys = [
      'retryAfter',
      'limitRequests',
      'limitTokens',
      'remainingRequests',
      'remainingTokens',
      'resetRequests',
      'resetTokens',
    ] as const;
    const result = Object.fromEntries(
      keys
        .map((key) => [key, this.optionalString(record[key])] as const)
        .filter(([, item]) => item !== undefined),
    ) as NonNullable<RagStructuredCallFailureDiagnostic['rateLimit']>;
    return Object.keys(result).length > 0 ? result : undefined;
  }

  private errorRecord(error: unknown): Record<string, unknown> {
    return this.asRecord(error);
  }

  private errorString(error: unknown, key: string): string | undefined {
    return this.optionalString(this.errorRecord(error)[key]);
  }

  private asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  private optionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }

  private isStructuredProviderStatus(
    value: unknown,
  ): value is RagStructuredCallFailureDiagnostic['providerStatus'] {
    return (
      (typeof value === 'number' && Number.isFinite(value)) ||
      value === 'NETWORK_ERROR' ||
      value === 'TIMEOUT'
    );
  }

  private structuredProviderCategory(
    value: unknown,
  ): RagStructuredCallFailureDiagnostic['providerCategory'] | undefined {
    return typeof value === 'string' &&
      [
        'AUTH_OR_CONFIGURATION_FAILURE',
        'ACCOUNT_LIMITED',
        'OUT_OF_CAPACITY',
        'PERMANENT_PROVIDER_FAILURE',
        'RATE_LIMITED',
        'TRANSIENT_PROVIDER_FAILURE',
        'UNKNOWN_PROVIDER_FAILURE',
      ].includes(value)
      ? (value as RagStructuredCallFailureDiagnostic['providerCategory'])
      : undefined;
  }

  private structuredJsonType(
    value: unknown,
  ): RagStructuredCallFailureDiagnostic['responseContentType'] | undefined {
    return typeof value === 'string' &&
      [
        'string',
        'array',
        'object',
        'number',
        'boolean',
        'null',
        'absent',
      ].includes(value)
      ? (value as RagStructuredCallFailureDiagnostic['responseContentType'])
      : undefined;
  }

  private formatRecentHistory(state: RagChatWorkflowState): string {
    const messages = boundRecentMessages(
      state.memory?.recentMessages ?? [],
      readRagPromptBounds(this.config),
    );

    if (messages.length === 0) {
      return '';
    }

    return messages
      .map((message) => `${message.role.toUpperCase()}: ${message.content}`)
      .join('\n');
  }

  private buildRouterReferentContext(state: RagChatWorkflowState) {
    const bounds = readRagPromptBounds(this.config);
    const allEventTypes = (state.memory?.recentMessages ?? [])
      .map((message) => message.eventType)
      .filter(
        (eventType): eventType is 'TEXT' | 'REEL_SHARE' =>
          eventType === 'TEXT' || eventType === 'REEL_SHARE',
      );
    const recentShareIndex = allEventTypes.lastIndexOf('REEL_SHARE');
    const recentEventTypes = allEventTypes.slice(-bounds.maxRouterEventTypes);
    if (
      recentShareIndex >= 0 &&
      recentShareIndex < allEventTypes.length - bounds.maxRouterEventTypes
    ) {
      recentEventTypes.unshift('REEL_SHARE');
    }
    const turnsSinceRecentShare =
      recentShareIndex < 0
        ? undefined
        : allEventTypes.length - recentShareIndex - 1;

    return {
      conversationHasSharedReelContext: state.hasSharedReelContext ?? false,
      accessibleSharedReelCount: state.accessibleReelIds?.length ?? 0,
      recentShareEvent:
        turnsSinceRecentShare !== undefined && turnsSinceRecentShare <= 2,
      turnsSinceRecentShare,
      recentEventTypes,
    };
  }

  private number(
    key: string,
    fallback: number,
    min: number,
    max: number,
  ): number {
    const parsed = Number(this.config.get<string>(key) ?? fallback);
    return Number.isFinite(parsed)
      ? Math.min(max, Math.max(min, parsed))
      : fallback;
  }

  private integer(
    key: string,
    fallback: number,
    min: number,
    max: number,
  ): number {
    return Math.round(this.number(key, fallback, min, max));
  }
}
