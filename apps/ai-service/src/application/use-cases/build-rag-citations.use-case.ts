import { isBaselineTurn } from '@ai/domain/services/baseline-turn';
import {
  CitationAttributionProviderError,
  type CitationAttributionCandidate,
  type CitationAttributionResult,
  type ICitationAttributionService,
} from '@ai/domain/interfaces/citation-attribution.service.interface';
import type { IAiApplicationConfig } from '@ai/domain/interfaces/ai-application-config.interface';
import type {
  RagChatWorkflowState,
  RagCitationEvidenceMapping,
  RagCitation,
  RagCitationCoverageResult,
  RagCitationDiagnostics,
} from '@ai/domain/interfaces/rag-chat-workflow.interface';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { truncateEvidenceText } from '@ai/domain/services/rag-prompt-bounds';
import { allowsGroundedGeneration } from '@ai/domain/services/rag-context-policy';

interface GroundedCitationCandidate {
  attribution: CitationAttributionCandidate;
  citation: RagCitation;
  sourceEvidenceId: string;
}

export interface RagCitationAssessment {
  citations: RagCitation[];
  coverage: RagCitationCoverageResult;
}

@Injectable()
export class BuildRagCitationsUseCase {
  private readonly logger = new Logger(BuildRagCitationsUseCase.name);
  private readonly maxCitations = 3;

  constructor(
    @Inject('ICitationAttributionService')
    private readonly citationAttributionService: ICitationAttributionService,
    @Optional()
    @Inject('IAiApplicationConfig')
    private readonly config?: IAiApplicationConfig,
  ) {}

  async execute(state: RagChatWorkflowState): Promise<RagCitationAssessment> {
    if (
      state.route?.intent !== 'REEL_VIDEO_QUESTION' ||
      !allowsGroundedGeneration(state.contextSufficiency, state.route)
    ) {
      return this.notRequired();
    }

    const answer = state.answer?.trim();
    if (!answer) {
      return this.notRequired();
    }

    if (
      state.finalFailureSource === 'NO_CONTEXT' ||
      (state.contextSufficiency?.recommendedAction === 'REFUSE_NO_CONTEXT' &&
        this.isEvidenceRefusal(answer))
    ) {
      return this.notRequired();
    }

    const candidates = this.buildCandidates(state);
    if (candidates.length === 0) {
      return this.notRequired();
    }
    const maxCitations = this.citationLimit(state);

    try {
      const fromDraft = this.draftAttribution(state, candidates);
      const attribution =
        fromDraft ??
        (await this.citationAttributionService.attribute({
          question: state.userMessage,
          answer,
          proposedClaims: state.answerClaims,
          candidates: candidates.map((candidate) => candidate.attribution),
          maxCitations,
        }));

      if (attribution.selections.length === 0) {
        const fallback = this.buildVerifierMappingFallback(state, candidates, {
          providerStatus: 'SUCCESS',
          semanticCalls: attribution.diagnostics?.semanticCalls,
          maxCitations,
        });
        if (fallback) return fallback;
      }

      const byEvidenceId = new Map(
        candidates.map((candidate) => [
          candidate.attribution.evidenceId,
          candidate,
        ]),
      );
      const citations: RagCitation[] = [];
      const selectedEvidenceIds: string[] = [];
      const selectedEvidenceMappings: RagCitationEvidenceMapping[] = [];
      const seen = new Set<string>();

      for (const selection of attribution.selections) {
        const candidate = byEvidenceId.get(selection.evidenceId);
        if (!candidate || seen.has(selection.evidenceId)) continue;

        seen.add(selection.evidenceId);
        const citationIndex = citations.length;
        citations.push(candidate.citation);
        selectedEvidenceIds.push(selection.evidenceId);
        selectedEvidenceMappings.push({
          citationIndex,
          selectedEvidenceId: selection.evidenceId,
          evidenceId: candidate.sourceEvidenceId,
        });

        if (citations.length >= maxCitations) break;
      }

      const selected = new Set(selectedEvidenceIds);
      const supported = attribution.claims.filter(
        (claim) =>
          claim.supported &&
          claim.evidenceIds.length > 0 &&
          claim.evidenceIds.every((id) => selected.has(id)),
      );
      const factualClaimCount = Math.max(
        attribution.factualClaimCount,
        attribution.claims.length,
        state.answerClaims?.length ?? 0,
      );
      const coverage: RagCitationCoverageResult = {
        mode: 'LLM',
        coverage: factualClaimCount ? supported.length / factualClaimCount : 1,
        factualClaimCount,
        supportedClaimCount: supported.length,
        unsupportedClaims: attribution.claims
          .filter((claim) => !supported.includes(claim))
          .map((claim) => claim.claim)
          .slice(0, 6),
      };
      if (coverage.coverage < 1) {
        const verifierFallback = this.buildVerifierMappingFallback(
          state,
          candidates,
          {
            providerStatus: 'SUCCESS',
            semanticCalls: attribution.diagnostics?.semanticCalls,
            maxCitations,
          },
        );
        if (
          verifierFallback &&
          verifierFallback.coverage.coverage > coverage.coverage
        ) {
          return verifierFallback;
        }
      }
      return {
        citations,
        coverage: {
          ...coverage,
          diagnostics: {
            decisionSource: fromDraft ? 'DETERMINISTIC' : 'LLM',
            selectedEvidenceIds,
            deterministicSupportingEvidenceIds: [],
            selectedEvidenceMappings,
            modelRole: attribution.diagnostics?.modelRole,
            model: attribution.diagnostics?.model,
            providerStatus: fromDraft ? 'NOT_CALLED' : 'SUCCESS',
            ...(attribution.diagnostics?.semanticCalls
              ? { semanticCalls: attribution.diagnostics.semanticCalls }
              : {}),
          },
        },
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const providerFailure =
        error instanceof CitationAttributionProviderError ? error : undefined;
      const semanticCalls = providerFailure?.semanticCalls ?? [];
      const latestCall = semanticCalls.at(-1);
      const fallback = this.buildVerifierMappingFallback(state, candidates, {
        providerStatus: 'ERROR',
        semanticCalls,
        errorCode: latestCall?.errorCode,
        providerCategory: latestCall?.providerCategory,
        maxCitations,
      });
      if (fallback) return fallback;
      this.logger.warn(
        `[CitationAttribution] provider failed; citation coverage is incomplete: ${message}`,
      );

      return {
        citations: [],
        coverage: {
          mode: 'FALLBACK',
          coverage: 0,
          factualClaimCount: 1,
          supportedClaimCount: 0,
          unsupportedClaims: [answer.slice(0, 500)],
          diagnostics: {
            decisionSource: 'FALLBACK',
            selectedEvidenceIds: [],
            deterministicSupportingEvidenceIds: [],
            modelRole: 'CITATION_ATTRIBUTION',
            providerStatus: 'ERROR',
            ...(semanticCalls.length > 0 ? { semanticCalls } : {}),
            ...(latestCall?.errorCode
              ? { errorCode: latestCall.errorCode }
              : {}),
            ...(latestCall?.providerCategory
              ? { providerCategory: latestCall.providerCategory }
              : {}),
          },
        },
      };
    }
  }

  /**
   * The answer model already names the evidence behind each claim, and the draft contract checked those ids.
   * When every claim has one, they are used as the attribution instead of asking a second model. Any claim
   * without a known id sends the turn to the model, as before. On by default;
   * AI_RAG_CITATIONS_FROM_DRAFT_ENABLED=false asks the model every time.
   */
  private draftAttribution(
    state: RagChatWorkflowState,
    candidates: GroundedCitationCandidate[],
  ): CitationAttributionResult | undefined {
    const claims = state.answerClaims ?? [];
    if (
      !this.config?.boolean('AI_RAG_CITATIONS_FROM_DRAFT_ENABLED', true) ||
      isBaselineTurn() ||
      claims.length === 0
    )
      return undefined;
    const known = new Set(
      candidates.map((candidate) => candidate.attribution.evidenceId),
    );
    if (
      claims.some(
        (claim) =>
          claim.evidenceIds.length === 0 ||
          claim.evidenceIds.some((id) => !known.has(id)),
      )
    )
      return undefined;
    return {
      claims: claims.map((claim) => ({
        claim: claim.claim,
        supported: true,
        evidenceIds: claim.evidenceIds,
        confidence: 1,
      })),
      // One source per claim first, so a claim is not crowded out by another claim's second source.
      selections: [
        ...claims.map((claim) => claim.evidenceIds[0]),
        ...claims.flatMap((claim) => claim.evidenceIds.slice(1)),
      ].map((evidenceId) => ({ evidenceId, confidence: 1 })),
      factualClaimCount: claims.length,
      supportedClaimCount: claims.length,
      coverage: 1,
    };
  }

  private notRequired(): RagCitationAssessment {
    return {
      citations: [],
      coverage: {
        mode: 'NOT_REQUIRED',
        coverage: 1,
        factualClaimCount: 0,
        supportedClaimCount: 0,
        unsupportedClaims: [],
        diagnostics: {
          decisionSource: 'NOT_REQUIRED',
          selectedEvidenceIds: [],
          deterministicSupportingEvidenceIds: [],
          modelRole: 'CITATION_ATTRIBUTION',
          providerStatus: 'NOT_CALLED',
        },
      },
    };
  }

  private citationLimit(state: RagChatWorkflowState): number {
    if (state.retrievalPlan?.requiresReelCoverage !== true)
      return this.maxCitations;
    const reelCount = new Set(
      (state.retrievedChunks ?? [])
        .map((chunk) => chunk.reelId)
        .filter((reelId): reelId is string => Boolean(reelId)),
    ).size;
    const evidenceTypeCount = new Set(
      (state.route?.requiredEvidence ?? []).filter(
        (type) => type !== 'NONE' && type !== 'AUDIO',
      ),
    ).size;
    const coverageCount = reelCount * evidenceTypeCount;
    const generationEvidenceIds = new Set(
      (state.generationEvidence ?? [])
        .filter(
          (item) =>
            item.evidenceType !== 'USER_MEMORY' &&
            item.evidenceType !== 'CONVERSATION_MEMORY',
        )
        .map((item) => item.evidenceId),
    );
    const claimEvidenceIds = new Set([
      ...(state.answerClaims ?? []).flatMap((claim) => claim.evidenceIds),
      ...(state.verification?.supportedClaimMappings ?? []).flatMap(
        (mapping) => mapping.evidenceIds,
      ),
    ]);
    const citedClaimEvidenceCount = generationEvidenceIds.size
      ? [...claimEvidenceIds].filter((id) => generationEvidenceIds.has(id))
          .length
      : claimEvidenceIds.size;
    const availableEvidenceCount =
      generationEvidenceIds.size || state.rerankedChunks.length;
    const requiredCitationCount = Math.max(
      coverageCount,
      citedClaimEvidenceCount,
    );
    return Math.max(
      this.maxCitations,
      Math.min(availableEvidenceCount, requiredCitationCount),
    );
  }

  private buildVerifierMappingFallback(
    state: RagChatWorkflowState,
    candidates: GroundedCitationCandidate[],
    input: {
      providerStatus: 'SUCCESS' | 'ERROR';
      semanticCalls?: RagCitationDiagnostics['semanticCalls'];
      errorCode?: string;
      providerCategory?: RagCitationDiagnostics['providerCategory'];
      maxCitations: number;
    },
  ): RagCitationAssessment | undefined {
    if (!state.verification?.passed) return undefined;

    const byEvidenceId = new Map(
      candidates.map((candidate) => [
        candidate.attribution.evidenceId,
        candidate,
      ]),
    );
    const selectedEvidenceIds = [
      ...new Set(
        (state.verification.supportedClaimMappings ?? []).flatMap(
          (mapping) => mapping.evidenceIds,
        ),
      ),
    ].filter((evidenceId) => byEvidenceId.has(evidenceId));
    if (selectedEvidenceIds.length === 0) return undefined;

    const selectedCandidates = selectedEvidenceIds
      .slice(0, input.maxCitations)
      .map((evidenceId) => byEvidenceId.get(evidenceId))
      .filter(
        (candidate): candidate is GroundedCitationCandidate =>
          candidate !== undefined,
      );
    const citations = selectedCandidates.map((candidate) => candidate.citation);
    const selectedIds = selectedCandidates.map(
      (candidate) => candidate.attribution.evidenceId,
    );
    const selectedEvidenceMappings = selectedCandidates.map(
      (candidate, citationIndex) => ({
        citationIndex,
        selectedEvidenceId: candidate.attribution.evidenceId,
        evidenceId: candidate.sourceEvidenceId,
      }),
    );
    const mappings = state.verification.supportedClaimMappings ?? [];
    const selected = new Set(selectedIds);
    const supportedMappings = mappings.filter(
      (mapping) =>
        mapping.evidenceIds.length > 0 &&
        mapping.evidenceIds.every((id) => selected.has(id)),
    );
    const factualClaimCount = Math.max(
      1,
      mappings.length,
      state.answerClaims?.length ?? 0,
    );
    const supportedClaimCount = supportedMappings.length;

    return {
      citations,
      coverage: {
        mode: 'FALLBACK',
        coverage: supportedClaimCount / factualClaimCount,
        factualClaimCount,
        supportedClaimCount,
        unsupportedClaims: [
          ...new Set([
            ...mappings
              .filter((mapping) => !supportedMappings.includes(mapping))
              .map((mapping) => mapping.claim),
            ...(state.answerClaims ?? [])
              .filter(
                (claim) =>
                  !supportedMappings.some(
                    (mapping) =>
                      mapping.claim.trim().toLowerCase() ===
                      claim.claim.trim().toLowerCase(),
                  ),
              )
              .map((claim) => claim.claim),
          ]),
        ].slice(0, 6),
        diagnostics: {
          decisionSource: 'FALLBACK',
          selectedEvidenceIds: selectedIds,
          deterministicSupportingEvidenceIds: [],
          selectedEvidenceMappings,
          modelRole: 'CITATION_ATTRIBUTION',
          providerStatus: input.providerStatus,
          ...(input.semanticCalls
            ? { semanticCalls: input.semanticCalls }
            : {}),
          ...(input.errorCode ? { errorCode: input.errorCode } : {}),
          ...(input.providerCategory
            ? { providerCategory: input.providerCategory }
            : {}),
        },
      },
    };
  }

  private buildCandidates(
    state: RagChatWorkflowState,
  ): GroundedCitationCandidate[] {
    const seen = new Set<string>();
    const candidates: GroundedCitationCandidate[] = [];

    const sources = state.generationEvidence
      ? state.generationEvidence.flatMap((item) => {
          const source = state.rerankedChunks.find(
            (chunk) =>
              chunk.chunkId === item.sourceId &&
              chunk.reelId === item.reelId &&
              (chunk.evidenceType ?? 'TRANSCRIPT') === item.evidenceType,
          );
          return source
            ? [{ ...source, chunkId: item.sourceId, ...item, tags: [] }]
            : [];
        })
      : state.rerankedChunks;
    for (const chunk of sources) {
      const key = `${chunk.reelId}:${chunk.chunkId}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const evidenceType = chunk.evidenceType ?? 'TRANSCRIPT';
      if (
        evidenceType === 'USER_MEMORY' ||
        evidenceType === 'CONVERSATION_MEMORY'
      )
        continue;
      const evidence =
        chunk.evidenceText?.trim() ||
        (evidenceType === 'METADATA'
          ? [
              chunk.title?.trim(),
              chunk.tags?.join(', '),
              chunk.description?.trim(),
              chunk.chunkText?.trim(),
            ]
              .filter(Boolean)
              .join(' - ')
          : chunk.chunkText?.trim());
      if (!evidence) continue;

      const startTime = this.toOptionalNumber(chunk.startTime);
      const endTime = this.toOptionalNumber(chunk.endTime);
      const evidenceId =
        'evidenceId' in chunk
          ? String(chunk.evidenceId)
          : `e${candidates.length}`;

      candidates.push({
        attribution: {
          evidenceId,
          reelId: chunk.reelId,
          evidenceType,
          evidenceText: this.exactQuote(evidence, 1_200),
          title: chunk.title ?? undefined,
          startTime,
          endTime,
        },
        citation: {
          sourceType: 'REEL',
          reelId: chunk.reelId,
          evidenceType,
          title: chunk.title ?? undefined,
          startTime,
          endTime,
          quote: truncateEvidenceText(evidence, 240, state.answer),
        },
        sourceEvidenceId: chunk.chunkId,
      });

      if (candidates.length >= 12) break;
    }

    return candidates;
  }

  private toOptionalNumber(
    value: number | null | undefined,
  ): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return undefined;
    }

    return value;
  }

  private exactQuote(value: string, maxLength: number): string {
    const clean = value.replace(/\s+/g, ' ').trim();

    if (clean.length <= maxLength) {
      return clean;
    }

    const boundary = clean.lastIndexOf(' ', maxLength);
    return clean.slice(0, boundary > 0 ? boundary : maxLength).trim();
  }

  private isEvidenceRefusal(answer: string): boolean {
    return /^I\s*(?:do not|don't|don’t|cannot|can't|can’t|could not|couldn't|couldn’t|am unable to)\b/i.test(
      answer,
    );
  }
}
