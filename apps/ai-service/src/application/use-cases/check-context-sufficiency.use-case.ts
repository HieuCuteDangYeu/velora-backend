import { isBaselineTurn } from '@ai/domain/services/baseline-turn';
import type { IEvidenceAnswerCheck } from '@ai/domain/interfaces/evidence-answer-check.interface';
import type {
  RagChatWorkflowState,
  RagContextSufficiencyResult,
  RagGenerationEvidence,
  RagRequiredEvidence,
} from '@ai/domain/interfaces/rag-chat-workflow.interface';
import type {
  IStructuredLlmService,
  StructuredLlmCallDiagnostics,
  StructuredLlmJsonSchema,
} from '@ai/domain/interfaces/structured-llm.service.interface';
import type { ReelContextSearchResult } from '@common/content/interfaces/reel-context-search-result.interface';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  boundEvidence,
  boundPromptText,
  readRagPromptBounds,
  transcriptSegmentPromptBounds,
  transcriptSegmentRequestKind,
} from '@ai/domain/services/rag-prompt-bounds';
import { missingRequiredReelEvidencePairs } from '@ai/domain/services/rag-answer-contract';
import {
  isTranscriptSentenceSelectionRequest,
  selectTimestampTranscriptEvidence,
} from '@ai/domain/services/rag-transcript-sentence-selection';

interface RawContextSufficiencyResult {
  sufficient?: unknown;
  confidence?: unknown;
  supportedEvidenceIds?: unknown;
  reason?: unknown;
  userFacingReason?: unknown;
  recommendedAction?: unknown;
}

// Conservative share of normal speech density (about 12-15 characters a second), and the longest
// interval the density check asks for.
const MIN_RANGE_TEXT_CHARS_PER_SECOND = 4;
const MAX_RANGE_SECONDS_CHECKED = 120;

// Closest-excerpt vector distance above which the shared video is taken not to cover the question.
const DEFAULT_MAX_EVIDENCE_DISTANCE = 0.55;
// With the reranker as a second signal (see rerankerAlsoDisagrees).
const DEFAULT_SOFT_EVIDENCE_DISTANCE = 0.47;
const DEFAULT_MIN_RERANK_SCORE = 0.01;

@Injectable()
export class CheckContextSufficiencyUseCase {
  private readonly logger = new Logger(CheckContextSufficiencyUseCase.name);

  constructor(
    @Inject('IStructuredLlmService')
    private readonly structuredLlmService: IStructuredLlmService,
    @Inject('IAiApplicationConfig')
    private readonly config: IAiApplicationConfig,
    @Optional()
    @Inject('IEvidenceAnswerCheck')
    private readonly answerCheck?: IEvidenceAnswerCheck,
  ) {}

  async execute(
    state: RagChatWorkflowState,
  ): Promise<RagContextSufficiencyResult> {
    const requiredToolContext = this.checkRequiredToolContext(state);
    if (requiredToolContext) return requiredToolContext;

    if (!state.route?.needsRetrieval) {
      return {
        sufficient: true,
        confidence: 1,
        availableEvidence: ['NONE'],
        missingEvidence: [],
        supportedEvidenceIds: [],
        reason: 'Retrieval is not required for this intent.',
        recommendedAction: 'ANSWER',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'UNKNOWN',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    if (state.rerankedChunks.length === 0) {
      const missingReelIds = this.getMissingRequiredReelIds(state);
      return {
        sufficient: false,
        confidence: 1,
        availableEvidence: [],
        missingEvidence: this.getRequiredEvidence(state),
        supportedEvidenceIds: [],
        ...(missingReelIds.length > 0 ? { missingReelIds } : {}),
        reason: 'No retrieved reel evidence is available.',
        userFacingReason:
          'No relevant shared reel evidence is available in this conversation.',
        recommendedAction: 'REFUSE_NO_CONTEXT',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_NO_CONTEXT',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    const availableEvidence = this.getAvailableEvidence(state);
    if (this.hasUnmatchedExplicitReelTitle(state)) {
      return {
        sufficient: false,
        confidence: 1,
        availableEvidence,
        missingEvidence: [],
        supportedEvidenceIds: [],
        reason:
          'The explicitly requested Reel title does not match the accessible retrieved evidence.',
        userFacingReason:
          'That Reel is not available in this conversation’s shared context, so I cannot provide its content.',
        recommendedAction: 'REFUSE_NO_CONTEXT',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_REEL_TITLE_MISMATCH',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    const deterministicallyMissing = this.getRequiredEvidence(state).filter(
      (required) =>
        required !== 'NONE' && !availableEvidence.includes(required),
    );
    if (deterministicallyMissing.length > 0) {
      return {
        sufficient: false,
        confidence: 1,
        availableEvidence,
        missingEvidence: deterministicallyMissing,
        supportedEvidenceIds: [],
        reason: `Required evidence is unavailable: ${deterministicallyMissing.join(', ')}.`,
        userFacingReason: this.userFacingMissingEvidence(
          deterministicallyMissing,
        ),
        recommendedAction: 'REFUSE_NO_CONTEXT',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_REQUIRED_MODALITY',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    const missingReelIds = this.getMissingRequiredReelIds(state);
    if (missingReelIds.length > 0) {
      return {
        sufficient: false,
        confidence: 1,
        availableEvidence,
        missingEvidence: [],
        missingReelIds,
        supportedEvidenceIds: [],
        reason: `Required comparison Reel/modality evidence is missing: ${missingReelIds.join(', ')}.`,
        userFacingReason:
          'I found evidence for only part of the requested Reel and modality coverage, so I cannot answer completely.',
        recommendedAction: 'REFUSE_NO_CONTEXT',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_REQUIRED_MODALITY',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    const exactMultimodalRangeEvidenceIds =
      this.exactMultimodalRangeEvidenceIds(state);
    if (exactMultimodalRangeEvidenceIds) {
      return {
        sufficient: true,
        confidence: 1,
        availableEvidence,
        missingEvidence: [],
        supportedEvidenceIds: exactMultimodalRangeEvidenceIds,
        reason:
          'Timestamp-matched visual evidence and transcript evidence cover the requested single-Reel interval.',
        recommendedAction: 'ANSWER',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_MULTIMODAL_RANGE',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    const exactTranscriptRangeEvidenceId =
      this.exactTranscriptRangeEvidenceId(state);
    if (exactTranscriptRangeEvidenceId) {
      return {
        sufficient: true,
        confidence: 1,
        availableEvidence,
        missingEvidence: [],
        supportedEvidenceIds: [exactTranscriptRangeEvidenceId],
        reason:
          'An indexed transcript source exactly begins at the requested range and covers its full interval.',
        recommendedAction: 'ANSWER',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_TRANSCRIPT_RANGE',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    // A question the shared video does not cover: even its closest excerpt is far from the question, so
    // answering would present an unrelated excerpt as the answer (measured: 27 of 40 such questions got one).
    if (await this.evidenceFarFromQuestion(state)) {
      return {
        sufficient: false,
        confidence: 1,
        availableEvidence,
        missingEvidence: ['TRANSCRIPT'],
        supportedEvidenceIds: [],
        reason:
          'The closest transcript excerpt is far from the question; the shared video does not appear to cover it.',
        userFacingReason:
          'I could not find anything about that in the shared video, so I cannot answer it from the video.',
        recommendedAction: 'REFUSE_NO_CONTEXT',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_EVIDENCE_DISTANCE',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    // "Summarize what is said from 2:11 to 3:22": the excerpts that overlap the interval are its evidence.
    const rangeTranscriptEvidenceIds = this.rangeTranscriptEvidenceIds(state);
    if (rangeTranscriptEvidenceIds.length > 0) {
      return {
        sufficient: true,
        confidence: 1,
        availableEvidence,
        missingEvidence: [],
        supportedEvidenceIds: rangeTranscriptEvidenceIds,
        reason: 'Indexed transcript excerpts cover the requested interval.',
        recommendedAction: 'ANSWER',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_TRANSCRIPT_RANGE',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    // "What does the speaker say at 3:33?": an excerpt that spans that second is the evidence for it. A
    // literal model answers "no information at that timestamp" for an excerpt that merely contains the
    // second, so the question is settled from the timestamps instead of by a model call.
    const pointTranscriptEvidenceId = this.pointTranscriptEvidenceId(state);
    if (pointTranscriptEvidenceId) {
      return {
        sufficient: true,
        confidence: 1,
        availableEvidence,
        missingEvidence: [],
        supportedEvidenceIds: [pointTranscriptEvidenceId],
        reason: 'An indexed transcript excerpt spans the requested second.',
        recommendedAction: 'ANSWER',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_TRANSCRIPT_POINT',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    const semanticCalls: StructuredLlmCallDiagnostics[] = [];
    try {
      const primaryModel = this.config.model('CONTEXT_SUFFICIENCY');
      let model = primaryModel;
      let decisionSource: 'LLM' | 'LLM_FALLBACK' = 'LLM';
      let rawResult: RawContextSufficiencyResult;
      try {
        rawResult = await this.generateSemanticDecision(
          state,
          semanticCalls,
          primaryModel,
        );
      } catch (error: unknown) {
        const fallbackModel = this.config
          .get<string>('AI_ROUTER_FALLBACK_MODEL')
          ?.trim();
        if (
          !this.isTransientProviderError(error) ||
          !fallbackModel ||
          fallbackModel === primaryModel
        ) {
          throw error;
        }
        rawResult = await this.generateSemanticDecision(
          state,
          semanticCalls,
          fallbackModel,
        );
        model = fallbackModel;
        decisionSource = 'LLM_FALLBACK';
      }
      const result = this.normalize(rawResult, state);

      return {
        ...result,
        diagnostics: {
          providerStatus: 'SUCCESS',
          decisionSource: result.diagnostics?.decisionSource ?? decisionSource,
          modelRole: 'CONTEXT_SUFFICIENCY',
          model,
          semanticCalls: semanticCalls.map(
            ({ requestId: _requestId, ...call }) => {
              void _requestId;
              return call;
            },
          ),
        },
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[ContextSufficiency] semantic check failed closed: ${message}`,
      );
      return {
        sufficient: false,
        confidence: 0,
        availableEvidence,
        missingEvidence: this.getMissingRequiredEvidence(
          state,
          availableEvidence,
        ),
        ...(this.getMissingRequiredReelIds(state).length > 0
          ? { missingReelIds: this.getMissingRequiredReelIds(state) }
          : {}),
        supportedEvidenceIds: [],
        reason: 'Required semantic context sufficiency check was unavailable.',
        userFacingReason:
          'I could not verify that the shared reel evidence answers this question reliably.',
        recommendedAction: 'REFUSE_NO_CONTEXT',
        diagnostics: {
          providerStatus: 'ERROR',
          decisionSource: 'FAIL_CLOSED',
          modelRole: 'CONTEXT_SUFFICIENCY',
          semanticCalls: semanticCalls.map(
            ({ requestId: _requestId, ...call }) => {
              void _requestId;
              return call;
            },
          ),
        },
      };
    }
  }

  private checkRequiredToolContext(
    state: RagChatWorkflowState,
  ): RagContextSufficiencyResult | undefined {
    if (state.route?.needsRetrieval) return undefined;

    const requiredTools = state.route?.toolPlan?.requiredTools ?? [];
    const execution = state.contextToolExecution;
    if (requiredTools.length === 0 || !execution) return undefined;

    const hasSummary = Boolean(state.conversationMemory?.summary?.trim());
    const hasRecentConversation =
      (state.memory?.recentMessages?.length ?? 0) > 0;
    const hasContext = (tool: (typeof requiredTools)[number]): boolean => {
      if (tool === 'search_user_memory') {
        return (state.userMemories?.memories.length ?? 0) > 0;
      }
      if (tool === 'get_conversation_summary') {
        return hasSummary || hasRecentConversation;
      }
      return execution.calls.some(
        (call) => call.toolName === tool && call.status === 'SUCCESS',
      );
    };

    const missingTools = requiredTools.filter((tool) => !hasContext(tool));
    const availableEvidence: RagRequiredEvidence[] = [];
    if (
      (state.userMemories?.memories.length ?? 0) > 0 &&
      state.route?.requiredEvidence.includes('USER_MEMORY')
    ) {
      availableEvidence.push('USER_MEMORY');
    }
    if (
      (hasSummary || hasRecentConversation) &&
      state.route?.requiredEvidence.includes('CONVERSATION_MEMORY')
    ) {
      availableEvidence.push('CONVERSATION_MEMORY');
    }

    if (missingTools.length === 0) {
      return {
        sufficient: true,
        confidence: 1,
        availableEvidence,
        missingEvidence: [],
        supportedEvidenceIds: [],
        reason: 'Required context tools returned usable context.',
        recommendedAction: 'ANSWER',
        diagnostics: {
          providerStatus: execution.providerStatus,
          decisionSource: 'DETERMINISTIC_REQUIRED_TOOL',
          modelRole: 'CONTEXT_SUFFICIENCY',
        },
      };
    }

    const missingEvidence = (state.route?.requiredEvidence ?? []).filter(
      (evidence) =>
        evidence !== 'NONE' && !availableEvidence.includes(evidence),
    );
    const userFacingReason =
      state.route?.intent === 'USER_MEMORY_QUESTION'
        ? 'I do not have a matching saved memory to answer that reliably.'
        : 'I do not have enough conversation context to answer that reliably.';

    return {
      sufficient: false,
      confidence: execution.providerStatus === 'ERROR' ? 0 : 1,
      availableEvidence,
      missingEvidence,
      supportedEvidenceIds: [],
      reason: `Required context tool did not return usable context: ${missingTools.join(', ')}.`,
      userFacingReason,
      recommendedAction: 'REFUSE_NO_CONTEXT',
      diagnostics: {
        providerStatus: execution.providerStatus,
        decisionSource: 'DETERMINISTIC_REQUIRED_TOOL',
        modelRole: 'CONTEXT_SUFFICIENCY',
      },
    };
  }

  private async generateSemanticDecision(
    state: RagChatWorkflowState,
    semanticCalls: StructuredLlmCallDiagnostics[],
    model: string,
  ): Promise<RawContextSufficiencyResult> {
    return await this.structuredLlmService.generateObject<RawContextSufficiencyResult>(
      {
        systemPrompt: this.buildSystemPrompt(state),
        userPrompt: this.buildUserPrompt(state),
        jsonSchema: this.getJsonSchema(),
        maxTokens: this.config.maxCompletionTokens('CONTEXT_SUFFICIENCY'),
        modelRole: 'CONTEXT_SUFFICIENCY',
        temperature: 0,
        model,
        timeoutMs: this.config.timeoutMs('CONTEXT_SUFFICIENCY'),
        schemaVersion: 'context-sufficiency-v2',
        onDiagnostics: (call) => semanticCalls.push(call),
      },
    );
  }

  private isTransientProviderError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const record = error as { code?: unknown; transient?: unknown };
    return (
      record.code === 'STRUCTURED_COMPLETION_PROVIDER_ERROR' &&
      record.transient === true
    );
  }

  private buildSystemPrompt(state: RagChatWorkflowState): string {
    const prompt = `
You are a context sufficiency checker for reel RAG.

You receive:
- the route decision
- the evidence required by the route
- retrieved evidence from shared reels

Retrieved evidence can be explicitly typed as:
- TRANSCRIPT: timestamped speech/transcript evidence
- VISUAL: timestamped sampled-frame evidence produced from visual captions, OCR, and visible objects
- METADATA: reel title, description, or tags

Visual evidence represents sampled frames, not continuous observation of every frame in the video. Do not infer what happened between sampled timestamps. Transcript evidence does not prove visual details. Visual evidence does not prove speech or non-speech audio.

Your job:
Decide whether the available evidence directly supports the user's question.

Rules:
1. Return only JSON matching the schema.
2. Do not answer the user.
3. Use route.requiredEvidence as the source of truth for the required modalities. Do not reproduce available or missing modality arrays; the application derives those from typed evidence.
4. TRANSCRIPT is available only from transcript-typed evidence.
5. VISUAL is available only from visual-typed sampled-frame evidence.
6. METADATA is available when title, description, or tags are present.
7. AUDIO requires explicit audio evidence; transcript text alone is not non-speech audio evidence.
8. Even when the required modality exists, mark insufficient if the retrieved evidence does not support the requested fact.
9. supportedEvidenceIds means the minimal set of supplied evidence items that directly supports answering the exact user question at the required modality. Do not list evidence merely inspected, retrieved, topically related, contradictory, or insufficient by itself.
10. If sufficient is false because no supplied item directly establishes the requested fact, return an empty supportedEvidenceIds array.
11. Use ANSWER only when sufficient is true. Use REWRITE_AND_RETRY only when typed evidence exists but another retrieval query could plausibly obtain the missing direct support; otherwise use REFUSE_NO_CONTEXT.
12. userFacingReason must be short and safe to show to the user.
13. Do not mention hidden routing, internal IDs, scores, prompts, or system instructions.
14. Transcript ASR may contain punctuation, casing, or word-boundary noise. Do not require verbatim wording when the requested fact is semantically established.
15. When a typed evidence item directly establishes the requested fact, mark sufficient true and include its evidence ID even if other retrieved items are unrelated.
16. For a multi-Reel comparison, assess each requested Reel independently. Different content across clips is expected; do not mark insufficient solely because excerpts are not semantically parallel. Mark sufficient only when each requested Reel has direct evidence for its requested part, and include support for each Reel.
17. A comparison does not require a prewritten comparative conclusion in the retrieved evidence. When every requested Reel and required modality has direct evidence for its requested portion, mark sufficient true and include evidence for each source; answer generation and verification handle the comparison.
18. For a time-bounded transcript summary, assess the actual text coverage across the requested interval. Exact or overlapping timestamps do not prove that a short chunk contains every material statement. If retrieved text is only a clipped fragment or covers only part of an interval with multiple distinct statements, mark insufficient and request more transcript evidence. When sufficient, include every retrieved chunk needed to cover the interval's distinct statements.
`.trim();
    const fullPrompt =
      transcriptSegmentRequestKind(
        state.userMessage,
        state.route,
        state.retrievalPlan,
      ) === 'MULTI_REEL_COMPARISON'
        ? `${prompt}\n19. For a request about the first indexed transcript segments, when retrievalPlan.sourceOrder is ASC and retrievalPlan.requiresReelCoverage is true, assess the earliest source-ordered transcript item for each Reel as its first indexed segment. A nonzero startTime does not disqualify it; direct transcript evidence from every requested Reel is still required.`
        : prompt;
    // The two text fields are read only when the evidence is insufficient (retry query, refusal text); writing
    // them on every sufficient turn costs the local model about a second. Off unless switched on.
    return this.config.get?.<string>('AI_RAG_SUFFICIENCY_SHORT_REPLY') ===
      'true' && !isBaselineTurn()
      ? `${fullPrompt}\nWhen sufficient is true, set reason and userFacingReason to empty strings.`
      : fullPrompt;
  }

  private buildUserPrompt(state: RagChatWorkflowState): string {
    const bounds = transcriptSegmentPromptBounds(
      readRagPromptBounds(this.config),
      transcriptSegmentRequestKind(
        state.userMessage,
        state.route,
        state.retrievalPlan,
      ),
    );
    const boundedChunks = boundEvidence(state.rerankedChunks, bounds, {
      preserveTail: true,
      focusText: state.userMessage,
      preserveReelCoverage: state.retrievalPlan?.requiresReelCoverage === true,
      requiredEvidenceTypes: state.route?.requiredEvidence ?? [],
    });
    return `
Route decision:
${JSON.stringify({
  intent: state.route?.intent,
  reelQuestionType: state.route?.reelQuestionType,
  requiredEvidence: state.route?.requiredEvidence ?? [],
  requiresReelCoverage: state.retrievalPlan?.requiresReelCoverage === true,
  retrievalPlan: state.retrievalPlan
    ? {
        sourceOrder: state.retrievalPlan.sourceOrder,
        searchLimit: state.retrievalPlan.searchLimit,
        requiresReelCoverage: state.retrievalPlan.requiresReelCoverage === true,
      }
    : undefined,
})}

User question:
${boundPromptText(state.userMessage, bounds.maxUserMessageChars)}

Available evidence modalities:
${JSON.stringify(this.getAvailableEvidence(state))}

Retrieved reel evidence:
${JSON.stringify(
  boundedChunks.map((chunk, index) => ({
    evidenceId: `e${index}`,
    evidenceType: chunk.evidenceType ?? 'TRANSCRIPT',
    title: chunk.title,
    description: chunk.description,
    tags: chunk.tags,
    startTime: chunk.startTime,
    endTime: chunk.endTime,
    matchedBy: chunk.matchedBy,
    evidenceText: chunk.evidenceText ?? chunk.chunkText,
  })),
)}
`.trim();
  }

  private getJsonSchema(): StructuredLlmJsonSchema {
    return {
      type: 'object',
      additionalProperties: false,
      required: [
        'sufficient',
        'confidence',
        'supportedEvidenceIds',
        'reason',
        'userFacingReason',
        'recommendedAction',
      ],
      properties: {
        sufficient: { type: 'boolean' },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
        supportedEvidenceIds: {
          type: 'array',
          maxItems: 8,
          items: { type: 'string', maxLength: 64 },
        },
        reason: { type: 'string', maxLength: 400 },
        userFacingReason: { type: 'string', maxLength: 300 },
        recommendedAction: {
          type: 'string',
          enum: ['ANSWER', 'REFUSE_NO_CONTEXT', 'REWRITE_AND_RETRY'],
        },
      },
    };
  }

  private normalize(
    raw: RawContextSufficiencyResult,
    state: RagChatWorkflowState,
  ): RagContextSufficiencyResult {
    const rawRecommendedAction =
      raw.recommendedAction === 'ANSWER' ||
      raw.recommendedAction === 'REFUSE_NO_CONTEXT' ||
      raw.recommendedAction === 'REWRITE_AND_RETRY'
        ? raw.recommendedAction
        : 'ANSWER';
    const missingReelIds = this.getMissingRequiredReelIds(state);
    const directComparisonEvidenceIds =
      this.getCompleteFirstSegmentComparisonEvidenceIds(state);
    const sufficient =
      missingReelIds.length === 0 &&
      (directComparisonEvidenceIds !== undefined ||
        (typeof raw.sufficient === 'boolean'
          ? raw.sufficient
          : rawRecommendedAction === 'ANSWER'));
    const recommendedAction = sufficient
      ? 'ANSWER'
      : rawRecommendedAction === 'REWRITE_AND_RETRY' &&
          missingReelIds.length === 0
        ? 'REWRITE_AND_RETRY'
        : 'REFUSE_NO_CONTEXT';
    const availableEvidence = this.getAvailableEvidence(state);
    const missingEvidence = this.getMissingRequiredEvidence(
      state,
      availableEvidence,
    );
    const allowedEvidenceIds = new Set(
      state.rerankedChunks.map((_chunk, index) => `e${index}`),
    );
    const supportedEvidenceIds =
      directComparisonEvidenceIds ??
      (Array.isArray(raw.supportedEvidenceIds)
        ? [
            ...new Set(
              raw.supportedEvidenceIds.filter(
                (value): value is string =>
                  typeof value === 'string' && allowedEvidenceIds.has(value),
              ),
            ),
          ]
        : []);
    return {
      sufficient,
      confidence: directComparisonEvidenceIds
        ? 1
        : typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
          ? Math.min(Math.max(raw.confidence, 0), 1)
          : 0.5,
      availableEvidence,
      missingEvidence,
      ...(missingReelIds.length > 0 ? { missingReelIds } : {}),
      supportedEvidenceIds,
      reason: directComparisonEvidenceIds
        ? 'Source-ordered transcript evidence directly covers each explicitly requested Reel.'
        : typeof raw.reason === 'string' && raw.reason.trim()
          ? raw.reason.trim()
          : 'No sufficiency reason provided.',
      userFacingReason: directComparisonEvidenceIds
        ? undefined
        : typeof raw.userFacingReason === 'string' &&
            raw.userFacingReason.trim()
          ? raw.userFacingReason.trim()
          : undefined,
      recommendedAction,
      ...(directComparisonEvidenceIds
        ? {
            diagnostics: {
              providerStatus: 'SUCCESS' as const,
              decisionSource: 'DETERMINISTIC_COMPLETE_REEL_COVERAGE' as const,
            },
          }
        : {}),
    };
  }

  private hasUnmatchedExplicitReelTitle(state: RagChatWorkflowState): boolean {
    if (state.route?.intent !== 'REEL_VIDEO_QUESTION') return false;

    const requestedTitles = this.explicitEpisodeTitles(state.userMessage).map(
      (title) => this.normalizeReelTitle(title),
    );
    if (requestedTitles.length === 0) return false;

    const availableTitles = new Set(
      state.rerankedChunks
        .map((chunk) => chunk.title?.trim() ?? '')
        .filter(Boolean)
        .map((title) => this.normalizeReelTitle(title)),
    );
    // A requested title matches a retrieved Reel when the two normalized titles are equal or one is a whole-word
    // run inside the other ("Episode 12" for "Episode 12 | Building Your Brand", or the full title with a
    // "[prefix] " the library added). "Episode 1" does not match "Episode 10", and "Episode 10" does not match
    // "Episode 14", so a request for a different Reel is still refused.
    return requestedTitles.some(
      (title) =>
        ![...availableTitles].some((available) =>
          this.reelTitlesMatch(title, available),
        ),
    );
  }

  private reelTitlesMatch(requested: string, available: string): boolean {
    if (requested === available) return true;
    // On by default; AI_RAG_TITLE_CONTAINMENT_ENABLED=false requires equal titles again.
    if (
      isBaselineTurn() ||
      this.config.get?.<string>('AI_RAG_TITLE_CONTAINMENT_ENABLED') === 'false'
    ) {
      return false;
    }
    const containsRun = (outer: string, inner: string): boolean =>
      inner.length > 0 && ` ${outer} `.includes(` ${inner} `);
    return (
      containsRun(available, requested) || containsRun(requested, available)
    );
  }

  private getCompleteFirstSegmentComparisonEvidenceIds(
    state: RagChatWorkflowState,
  ): string[] | undefined {
    if (
      state.route?.intent !== 'REEL_VIDEO_QUESTION' ||
      state.retrievalPlan?.sourceOrder !== 'ASC' ||
      state.retrievalPlan.requiresReelCoverage !== true ||
      transcriptSegmentRequestKind(
        state.userMessage,
        state.route,
        state.retrievalPlan,
      ) !== 'MULTI_REEL_COMPARISON'
    ) {
      return undefined;
    }

    const requestedTitles = this.explicitEpisodeTitles(state.userMessage).map(
      (title) => this.normalizeReelTitle(title),
    );
    if (requestedTitles.length < 2) return undefined;

    const reelIds = requestedTitles.map((title) => {
      const matchedReelIds = new Set(
        state.rerankedChunks
          .filter(
            (chunk) =>
              this.normalizeReelTitle(chunk.title ?? '') === title &&
              chunk.reelId,
          )
          .map((chunk) => chunk.reelId),
      );
      return matchedReelIds.size === 1 ? [...matchedReelIds][0] : undefined;
    });
    if (
      reelIds.some((reelId) => !reelId) ||
      new Set(reelIds).size !== requestedTitles.length
    ) {
      return undefined;
    }

    const requiredEvidence = this.getRequiredEvidence(state).filter(
      (type) => type !== 'NONE' && type !== 'AUDIO',
    );
    const requestedReelIds = reelIds as string[];
    if (
      requiredEvidence.length === 0 ||
      missingRequiredReelEvidencePairs(
        state.rerankedChunks,
        requestedReelIds,
        requiredEvidence,
      ).length > 0 ||
      requestedReelIds.some((reelId) =>
        requiredEvidence.some(
          (type) =>
            !state.rerankedChunks.some(
              (chunk) =>
                chunk.reelId === reelId &&
                (chunk.evidenceType ?? 'TRANSCRIPT') === type &&
                this.hasEvidenceText(chunk),
            ),
        ),
      )
    ) {
      return undefined;
    }

    return state.rerankedChunks.flatMap((chunk, index) =>
      requestedReelIds.includes(chunk.reelId) &&
      requiredEvidence.includes(chunk.evidenceType ?? 'TRANSCRIPT') &&
      this.hasEvidenceText(chunk)
        ? [`e${index}`]
        : [],
    );
  }

  private pointTranscriptEvidenceId(
    state: RagChatWorkflowState,
  ): string | undefined {
    const plan = state.retrievalPlan;
    const second = plan?.transcriptTimestampSec;
    if (
      state.route?.reelQuestionType !== 'TRANSCRIPT_CONTENT' ||
      isTranscriptSentenceSelectionRequest(state.route) ||
      plan?.requiresReelCoverage === true ||
      plan?.sourceOrder !== 'ASC' ||
      typeof second !== 'number' ||
      !Number.isFinite(second) ||
      plan.transcriptTimestampEndSec !== undefined
    ) {
      return undefined;
    }
    const index = state.rerankedChunks.findIndex(
      (chunk) =>
        (chunk.evidenceType ?? 'TRANSCRIPT') === 'TRANSCRIPT' &&
        Boolean(chunk.evidenceText?.trim() || chunk.chunkText.trim()) &&
        typeof chunk.startTime === 'number' &&
        typeof chunk.endTime === 'number' &&
        chunk.startTime <= second &&
        second <= chunk.endTime,
    );
    return index >= 0 ? `e${index}` : undefined;
  }

  /**
   * Vector distance of the closest retrieved excerpt (0 identical, about 0.4 for a question the video
   * answers, about 0.6 for one it does not; measured 2026-11-26 on 79 covered and 40 uncovered questions:
   * 97.5% of covered and 85% of uncovered questions fall on the right side of 0.55). Verified live: questions
   * about topics a video does not cover were answered 27 of 40 times without the guard and 4 of 40 with it,
   * at the price of about 3% of covered questions refused. Fails open: only ordinary transcript questions
   * with a numeric distance on every excerpt are judged. AI_CONTEXT_EVIDENCE_DISTANCE_GUARD=false turns it off.
   */
  private async evidenceFarFromQuestion(
    state: RagChatWorkflowState,
  ): Promise<boolean> {
    if (
      this.config.get?.<string>('AI_CONTEXT_EVIDENCE_DISTANCE_GUARD') ===
      'false'
    ) {
      return false;
    }
    const limit = Number(
      this.config.get?.<string>('AI_CONTEXT_MAX_EVIDENCE_DISTANCE') ??
        DEFAULT_MAX_EVIDENCE_DISTANCE,
    );
    const plan = state.retrievalPlan;
    const required = (state.route?.requiredEvidence ?? []).filter(
      (item) => item !== 'NONE',
    );
    if (
      !Number.isFinite(limit) ||
      limit <= 0 ||
      state.route?.intent !== 'REEL_VIDEO_QUESTION' ||
      state.route.reelQuestionType !== 'TRANSCRIPT_CONTENT' ||
      required.some((item) => item !== 'TRANSCRIPT') ||
      isTranscriptSentenceSelectionRequest(state.route) ||
      plan?.requiresReelCoverage === true ||
      plan?.sourceOrder === 'ASC' ||
      plan?.transcriptTimestampSec !== undefined ||
      plan?.sourceTimestampSec !== undefined
    ) {
      return false;
    }
    const chunks = (
      state.retrievedChunks.length > 0
        ? state.retrievedChunks
        : state.rerankedChunks
    ).filter((chunk) => (chunk.evidenceType ?? 'TRANSCRIPT') === 'TRANSCRIPT');
    if (
      chunks.length === 0 ||
      chunks.some((chunk) => typeof chunk.distance !== 'number')
    ) {
      return false;
    }
    const closest = Math.min(
      ...chunks.map((chunk) => chunk.distance as number),
    );
    const rerankScores = state.rerankedChunks
      .map((chunk) => chunk.rerankScore)
      .filter((score): score is number => typeof score === 'number');
    this.logger.debug(
      `[ContextSufficiency] evidence signals closestDistance=${closest.toFixed(3)} excerpts=${chunks.length} reranked=${state.rerankedChunks.length} rerankScored=${rerankScores.length} bestRerank=${rerankScores.length ? Math.max(...rerankScores).toFixed(4) : 'n/a'}`,
    );
    if (closest > limit)
      return !(await this.excerptsAnswer(state, chunks, closest));
    return this.rerankerAlsoDisagrees(state, closest);
  }

  /**
   * Just past the limit, a covered question whose excerpt is phrased far from it (a Korean question at 0.566 whose
   * closest excerpt states the answer) would be refused; the remote check lifts the refusal only when it judges that
   * the excerpts answer the question. Uncovered questions in that band were all judged unanswered (27 of 27 at
   * 0.55-0.65, measured offline 2026-11-27). Anything else, including a failed check, keeps the refusal.
   */
  private async excerptsAnswer(
    state: RagChatWorkflowState,
    chunks: RagChatWorkflowState['retrievedChunks'],
    closest: number,
  ): Promise<boolean> {
    const band = this.answerCheck?.rescueMaxDistance();
    if (!this.answerCheck || band === undefined || closest > band) return false;
    const excerpts = [...chunks]
      .sort((a, b) => (a.distance ?? 1) - (b.distance ?? 1))
      .map((chunk) => chunk.evidenceText ?? chunk.chunkText ?? '');
    const answered = await this.answerCheck.answersQuestion(
      state.userMessage,
      excerpts,
    );
    this.logger.debug(
      `[ContextSufficiency] beyond the distance limit (${closest.toFixed(3)}); answer check: ${answered === undefined ? 'unknown' : answered}`,
    );
    return answered === true;
  }

  /**
   * Second signal for questions whose closest excerpt is only moderately far (the distance cannot tell them from
   * covered ones): the neural reranker scores relevance directly and gives about 0.000-0.006 to every one of 40
   * measured uncovered questions, while 27% of covered questions also score near 0 on their own, which is why it
   * only counts together with a distance above the soft limit (0.47; those covered ones sit at 0.39-0.47). On 79
   * covered and 40 uncovered questions, "distance > 0.47 and best rerank score < 0.01" refused all 40 uncovered
   * ones with no covered question refused beyond the two the plain distance limit already refuses. Opt-in
   * verified live on a build containing it: uncovered questions answered 3-4 of 40 with the distance limit alone
   * (two runs) and 0 of 40 with this signal, but covered questions are refused too (1 of 30 regular rows, and 2 of 3 in
   * a cooking video whose transcript retrieves poorly: distance 0.47-0.49 and rerank 0.0006-0.006, indistinguishable
   * from the uncovered ones). Opt-in (AI_CONTEXT_EVIDENCE_RERANK_GUARD=true); only the scored excerpts count, fails open when none is scored.
   */
  private rerankerAlsoDisagrees(
    state: RagChatWorkflowState,
    closestDistance: number,
  ): boolean {
    if (
      this.config.get?.<string>('AI_CONTEXT_EVIDENCE_RERANK_GUARD') !== 'true'
    ) {
      return false;
    }
    const softLimit = Number(
      this.config.get?.<string>('AI_CONTEXT_SOFT_EVIDENCE_DISTANCE') ??
        DEFAULT_SOFT_EVIDENCE_DISTANCE,
    );
    const floor = Number(
      this.config.get?.<string>('AI_CONTEXT_MIN_RERANK_SCORE') ??
        DEFAULT_MIN_RERANK_SCORE,
    );
    if (!Number.isFinite(softLimit) || !Number.isFinite(floor) || floor <= 0) {
      return false;
    }
    // The reranker scores only its top candidates (8); the neighbouring excerpts added around them carry no
    // score, so the scored ones decide and the rule fails open only when none is scored.
    const scores = state.rerankedChunks
      .filter((chunk) => (chunk.evidenceType ?? 'TRANSCRIPT') === 'TRANSCRIPT')
      .map((chunk) => chunk.rerankScore)
      .filter((score): score is number => typeof score === 'number');
    if (scores.length === 0) return false;
    return closestDistance > softLimit && Math.max(...scores) < floor;
  }

  private rangeTranscriptEvidenceIds(state: RagChatWorkflowState): string[] {
    const plan = state.retrievalPlan;
    const start = plan?.transcriptTimestampSec;
    const end = plan?.transcriptTimestampEndSec;
    if (
      state.route?.reelQuestionType !== 'TRANSCRIPT_CONTENT' ||
      isTranscriptSentenceSelectionRequest(state.route) ||
      plan?.requiresReelCoverage === true ||
      plan?.sourceOrder !== 'ASC' ||
      typeof start !== 'number' ||
      !Number.isFinite(start) ||
      typeof end !== 'number' ||
      !Number.isFinite(end) ||
      end <= start
    ) {
      return [];
    }
    const overlapping = state.rerankedChunks.flatMap((chunk, index) => {
      const text = (chunk.evidenceText?.trim() || chunk.chunkText.trim()) ?? '';
      return (chunk.evidenceType ?? 'TRANSCRIPT') === 'TRANSCRIPT' &&
        text &&
        typeof chunk.startTime === 'number' &&
        typeof chunk.endTime === 'number' &&
        chunk.endTime >= start &&
        chunk.startTime <= end
        ? [{ id: `e${index}`, chars: text.length }]
        : [];
    });
    // A short excerpt whose span merely contains the interval does not cover it: speech runs at about
    // 12-15 characters a second, so ask for a conservative share of that, capped for long ranges
    // because one read returns a bounded number of excerpts.
    const wanted =
      MIN_RANGE_TEXT_CHARS_PER_SECOND *
      Math.min(end - start, MAX_RANGE_SECONDS_CHECKED);
    const have = overlapping.reduce((sum, item) => sum + item.chars, 0);
    return have >= wanted ? overlapping.map((item) => item.id) : [];
  }

  private exactTranscriptRangeEvidenceId(
    state: RagChatWorkflowState,
  ): string | undefined {
    const plan = state.retrievalPlan;
    const start = plan?.transcriptTimestampSec ?? plan?.sourceTimestampSec;
    const end = plan?.transcriptTimestampEndSec ?? plan?.sourceTimestampEndSec;
    if (
      state.route?.reelQuestionType !== 'TRANSCRIPT_CONTENT' ||
      plan?.requiresReelCoverage === true ||
      plan?.sourceOrder !== 'ASC' ||
      !isTranscriptSentenceSelectionRequest(state.route) ||
      typeof start !== 'number' ||
      !Number.isFinite(start) ||
      typeof end !== 'number' ||
      !Number.isFinite(end) ||
      end < start
    ) {
      return undefined;
    }

    const candidates: RagGenerationEvidence[] = state.rerankedChunks.flatMap(
      (chunk, index) => {
        const evidenceText =
          chunk.evidenceText?.trim() || chunk.chunkText.trim();
        return (chunk.evidenceType ?? 'TRANSCRIPT') === 'TRANSCRIPT' &&
          evidenceText &&
          typeof chunk.startTime === 'number' &&
          typeof chunk.endTime === 'number'
          ? [
              {
                evidenceId: `e${index}`,
                sourceId: chunk.chunkId,
                reelId: chunk.reelId,
                indexVersion: chunk.indexVersion,
                evidenceType: 'TRANSCRIPT',
                startTime: chunk.startTime,
                endTime: chunk.endTime,
                evidenceText,
              },
            ]
          : [];
      },
    );
    const selected = selectTimestampTranscriptEvidence(candidates, {
      sourceTimestampSec: start,
      sourceTimestampEndSec: end,
    });
    if (
      !selected ||
      typeof selected.startTime !== 'number' ||
      typeof selected.endTime !== 'number' ||
      Math.abs(selected.startTime - start) > 0.05 ||
      selected.endTime < end - 0.05
    ) {
      return undefined;
    }
    return selected.evidenceId;
  }

  private exactMultimodalRangeEvidenceIds(
    state: RagChatWorkflowState,
  ): string[] | undefined {
    const plan = state.retrievalPlan;
    const required = state.route?.requiredEvidence ?? [];
    const visualTimestamp = plan?.visualTimestampSec;
    const start = plan?.transcriptTimestampSec;
    const end = plan?.transcriptTimestampEndSec;
    if (
      state.route?.reelQuestionType !== 'MULTIMODAL_CONTENT' ||
      plan?.requiresReelCoverage === true ||
      plan?.sourceOrder !== 'ASC' ||
      !required.includes('TRANSCRIPT') ||
      !required.includes('VISUAL') ||
      typeof visualTimestamp !== 'number' ||
      !Number.isFinite(visualTimestamp) ||
      typeof start !== 'number' ||
      !Number.isFinite(start) ||
      typeof end !== 'number' ||
      !Number.isFinite(end) ||
      end < start
    ) {
      return undefined;
    }

    const requestKind = transcriptSegmentRequestKind(
      state.userMessage,
      state.route,
      plan,
    );
    const bounds = transcriptSegmentPromptBounds(
      readRagPromptBounds(this.config),
      requestKind,
    );
    const boundedChunks = boundEvidence(state.rerankedChunks, bounds, {
      preserveTail: true,
      focusText: state.userMessage,
      preserveReelCoverage: false,
      requiredEvidenceTypes: required,
    });
    const visualIndex = boundedChunks.findIndex(
      (chunk) =>
        chunk.evidenceType === 'VISUAL' &&
        this.hasEvidenceText(chunk) &&
        typeof chunk.startTime === 'number' &&
        chunk.startTime <= visualTimestamp &&
        typeof chunk.endTime === 'number' &&
        chunk.endTime >= visualTimestamp,
    );
    const transcriptCandidates: RagGenerationEvidence[] = boundedChunks.flatMap(
      (chunk, index) => {
        const evidenceText =
          chunk.evidenceText?.trim() || chunk.chunkText.trim();
        return (chunk.evidenceType ?? 'TRANSCRIPT') === 'TRANSCRIPT' &&
          evidenceText &&
          typeof chunk.startTime === 'number' &&
          typeof chunk.endTime === 'number'
          ? [
              {
                evidenceId: `e${index}`,
                sourceId: chunk.chunkId,
                reelId: chunk.reelId,
                indexVersion: chunk.indexVersion,
                evidenceType: 'TRANSCRIPT',
                startTime: chunk.startTime,
                endTime: chunk.endTime,
                evidenceText,
              },
            ]
          : [];
      },
    );
    const transcript = selectTimestampTranscriptEvidence(transcriptCandidates, {
      sourceTimestampSec: start,
      sourceTimestampEndSec: end,
    });
    if (
      visualIndex < 0 ||
      !transcript ||
      typeof transcript.startTime !== 'number' ||
      transcript.startTime > start ||
      typeof transcript.endTime !== 'number' ||
      transcript.endTime < end
    ) {
      return undefined;
    }
    return [transcript.evidenceId, `e${visualIndex}`];
  }

  private explicitEpisodeTitles(message: string): string[] {
    return [...message.matchAll(/["“]([^"”]+)["”]/g)]
      .map((match) => match[1]?.trim() ?? '')
      .filter((title) => /\b(?:episode|chapter|part)\s+\d+\b/i.test(title));
  }

  private normalizeReelTitle(title: string): string {
    return title
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  }

  private getRequiredEvidence(
    state: RagChatWorkflowState,
  ): RagRequiredEvidence[] {
    const raw: RagRequiredEvidence[] = state.route?.requiredEvidence?.length
      ? [...state.route.requiredEvidence]
      : ['TRANSCRIPT'];

    if (
      state.route?.reelQuestionType === 'TRANSCRIPT_CONTENT' ||
      state.route?.reelQuestionType === 'REEL_METADATA'
    ) {
      const nonVisual = raw.filter(
        (item): item is RagRequiredEvidence => item !== 'VISUAL',
      );
      return nonVisual.length > 0 ? nonVisual : ['TRANSCRIPT'];
    }

    return raw;
  }

  private getMissingRequiredEvidence(
    state: RagChatWorkflowState,
    availableEvidence: RagRequiredEvidence[],
  ): RagRequiredEvidence[] {
    return this.getRequiredEvidence(state).filter(
      (required) =>
        required !== 'NONE' && !availableEvidence.includes(required),
    );
  }

  private getMissingRequiredReelIds(state: RagChatWorkflowState): string[] {
    if (state.retrievalPlan?.requiresReelCoverage !== true) return [];
    const expected = [
      ...new Set(state.retrievedChunks.map((chunk) => chunk.reelId)),
    ];
    const selected = new Set(state.rerankedChunks.map((chunk) => chunk.reelId));
    const missingSources = expected.filter((reelId) => !selected.has(reelId));
    const missingModalities = missingRequiredReelEvidencePairs(
      state.rerankedChunks,
      expected,
      this.getRequiredEvidence(state),
    ).map((pair) => pair.reelId);
    return [...new Set([...missingSources, ...missingModalities])];
  }

  private getAvailableEvidence(
    state: RagChatWorkflowState,
  ): RagRequiredEvidence[] {
    const evidence: RagRequiredEvidence[] = [];
    if (
      state.rerankedChunks.some(
        (chunk) =>
          (chunk.evidenceType ?? 'TRANSCRIPT') === 'TRANSCRIPT' &&
          this.hasEvidenceText(chunk),
      )
    ) {
      evidence.push('TRANSCRIPT');
    }
    if (
      state.rerankedChunks.some(
        (chunk) =>
          chunk.evidenceType === 'VISUAL' && this.hasEvidenceText(chunk),
      )
    ) {
      evidence.push('VISUAL');
    }
    if (state.rerankedChunks.some((chunk) => this.hasMetadata(chunk))) {
      evidence.push('METADATA');
    }
    return this.dedupeEvidence(evidence);
  }

  private hasEvidenceText(chunk: ReelContextSearchResult): boolean {
    return (chunk.evidenceText ?? chunk.chunkText).trim().length > 0;
  }

  private hasMetadata(chunk: ReelContextSearchResult): boolean {
    return (
      this.hasText(chunk.title) ||
      this.hasText(chunk.description) ||
      chunk.tags.some((tag) => this.hasText(tag))
    );
  }

  private hasText(value: string | undefined): boolean {
    return typeof value === 'string' && value.trim().length > 0;
  }

  private userFacingMissingEvidence(missing: RagRequiredEvidence[]): string {
    if (missing.includes('VISUAL')) {
      return 'I do not have relevant sampled visual evidence from the shared reel to answer that reliably.';
    }
    if (missing.includes('AUDIO')) {
      return 'I do not have the required audio evidence from the shared reel to answer that reliably.';
    }
    if (missing.includes('TRANSCRIPT')) {
      return 'I do not have relevant shared reel transcript context to answer that reliably.';
    }
    return 'I do not have the required shared reel evidence to answer that reliably.';
  }

  private dedupeEvidence(
    evidence: RagRequiredEvidence[],
  ): RagRequiredEvidence[] {
    const deduped = [...new Set(evidence)];
    return deduped.length > 1
      ? deduped.filter((item) => item !== 'NONE')
      : deduped;
  }
}
import type { IAiApplicationConfig } from '@ai/domain/interfaces/ai-application-config.interface';
