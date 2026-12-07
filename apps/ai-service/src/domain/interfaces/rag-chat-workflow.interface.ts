import type {
  AiRagCitation,
  AiRecommendedReel,
} from '@common/ai/dtos/ask-question-response.dto';
import type {
  AiChatMemoryContext,
  AiChatMessageContext,
} from '@common/ai/interfaces/chat-memory-context.interface';
import type { ConversationMemoryContext } from '@common/ai/interfaces/conversation-memory.interface';
import type { RelevantUserMemoriesContext } from '@common/ai/interfaces/user-memory.interface';
import type {
  StructuredLlmCallDiagnostics,
  StructuredProviderFailureCategory,
} from './structured-llm.service.interface';
import type { RagImageContext } from '../services/rag-image-context';
import type { ReelContextSearchResult } from '@common/content/interfaces/reel-context-search-result.interface';
import type { RagExperimentFlags } from '@common/ai/rag-experiment-flags';

export type RagChatIntent =
  | 'NORMAL_CHAT'
  | 'OFF_TOPIC'
  | 'REEL_VIDEO_QUESTION'
  | 'CONVERSATION_MEMORY_QUESTION'
  | 'USER_MEMORY_QUESTION'
  | 'TASK_ACTION_REQUEST';

export type RagReelQuestionType =
  | 'NONE'
  | 'TRANSCRIPT_CONTENT'
  | 'VISUAL_CONTENT'
  | 'AUDIO_CONTENT'
  | 'MULTIMODAL_CONTENT'
  | 'GENERAL_REEL_SUMMARY'
  | 'REEL_METADATA'
  | 'AMBIGUOUS_REEL_REFERENCE';

export type RagTranscriptRequestKind = 'NONE' | 'FIRST_COMPLETE_UTTERANCE';

export type RagRequiredEvidence =
  | 'NONE'
  | 'TRANSCRIPT'
  | 'VISUAL'
  | 'AUDIO'
  | 'METADATA'
  | 'CONVERSATION_MEMORY'
  | 'USER_MEMORY';

export type RagAgentToolName =
  | 'search_reel_content'
  | 'get_reel_context'
  | 'search_user_memory'
  | 'get_conversation_summary';

export type RagContextToolStatus = 'SUCCESS' | 'EMPTY' | 'DENIED' | 'ERROR';

export interface RagToolPlan {
  allowedTools: RagAgentToolName[];
  requiredTools: RagAgentToolName[];
}

export interface RagContextToolCallDiagnostics {
  toolName: RagAgentToolName;
  status: RagContextToolStatus;
  itemCount: number;
  latencyMs: number;
  errorCode?: string;
}

export interface RagContextToolExecutionDiagnostics {
  allowedTools: RagAgentToolName[];
  requiredTools: RagAgentToolName[];
  stepCount: number;
  calls: RagContextToolCallDiagnostics[];
  providerStatus: 'SUCCESS' | 'ERROR' | 'NOT_CALLED';
  failures?: Array<{
    stage: 'TOOL_MODEL' | 'FALLBACK_RETRIEVAL' | 'RERANK';
    errorCode: string;
    httpStatus?: number;
  }>;
}

export type RagReferenceTarget =
  | 'NONE'
  | 'SHARED_REEL'
  | 'CONVERSATION'
  | 'USER_MEMORY';

export type RagRouterSemanticInconsistencyType =
  | 'INVALID_INTENT'
  | 'INVALID_REFERENCE_TARGET'
  | 'INTENT_REFERENCE_MISMATCH'
  | 'SHARED_REEL_CONTEXT_UNAVAILABLE'
  | 'INTENT_REEL_TYPE_MISMATCH'
  | 'REQUIRED_EVIDENCE_MISMATCH'
  | 'INVALID_RECOMMENDATION_ACTION'
  | 'RECOMMENDATION_INTENT_MISMATCH'
  | 'RECOMMENDATION_PAYLOAD_MISMATCH';

export interface RagRouterSemanticInconsistencyDetails {
  actualIntent?: RagChatIntent;
  actualReferenceTarget?: RagReferenceTarget;
  expectedReferenceTarget?: RagReferenceTarget;
  actualReelQuestionType?: RagReelQuestionType;
  expectedReelQuestionType?: RagReelQuestionType;
  actualEvidence?: RagRequiredEvidence[];
  expectedEvidence?: RagRequiredEvidence[];
  recommendationActionType?: RagRecommendationAction['type'];
}

export interface RagRouterReferentContext {
  conversationHasSharedReelContext: boolean;
  accessibleSharedReelCount: number;
  recentShareEvent: boolean;
  turnsSinceRecentShare?: number;
  recentEventTypes: Array<'TEXT' | 'REEL_SHARE'>;
}

export type RagRecommendationAction =
  | {
      type: 'NONE';
      reason: string;
    }
  | {
      type: 'RECOMMEND_REELS';
      query?: string;
      minRelevantItems: number;
      allowPersonalizedFallback: boolean;
      reason: string;
    }
  | {
      type: 'SUGGEST_QUERIES';
      query?: string;
      suggestedQueries: string[];
      reason: string;
    };

export interface RagChatRouteDecision {
  intent: RagChatIntent;
  referenceTarget: RagReferenceTarget;
  needsRetrieval: boolean;
  needsUserMemory: boolean;
  needsConversationSummary: boolean;
  needsVerification: boolean;

  reelQuestionType: RagReelQuestionType;
  transcriptRequestKind: RagTranscriptRequestKind;
  requiredEvidence: RagRequiredEvidence[];

  recommendationAction: RagRecommendationAction;

  /** Model-selected tools after application policy validation. */
  toolPlan?: RagToolPlan;

  reason: string;
  diagnostics?: {
    modelRole: 'ROUTER';
    model?: string;
    providerStatus: 'SUCCESS' | 'ERROR' | 'NOT_CALLED';
    decisionSource: 'LLM' | 'LLM_FALLBACK' | 'FAIL_SAFE' | 'STRUCTURAL';
    semanticCalls?: StructuredLlmCallDiagnostics[];
    fallbackReason?: string;
  };
}

export type RagRetrievalMode = 'NONE' | 'REEL_VECTOR' | 'REEL_HYBRID';

export interface RagRetrievalPlan {
  sourceOrder?: 'ASC';
  sourceTimestampSec?: number;
  sourceTimestampEndSec?: number;
  /** Keep visual frame selection independent from a transcript time window. */
  visualTimestampSec?: number;
  transcriptTimestampSec?: number;
  transcriptTimestampEndSec?: number;
  /** Preserve one grounded evidence path per requested comparison Reel. */
  requiresReelCoverage?: boolean;
  mode: RagRetrievalMode;
  query: string;
  rewrittenQuery?: string;
  queries?: string[];
  searchLimit: number;
  rerankLimit: number;
  shouldRerank: boolean;
  reason: string;
  diagnostics?: {
    modelRole: 'RETRIEVAL_PLANNER';
    model?: string;
    providerStatus: 'SUCCESS' | 'ERROR' | 'NOT_CALLED';
    decisionSource: 'LLM' | 'FAIL_CLOSED' | 'NOT_REQUIRED';
    semanticCalls?: RagStructuredCallFailureDiagnostic[];
  };
}

export type RagRetrievalPlanActual = Pick<
  RagRetrievalPlan,
  | 'sourceOrder'
  | 'sourceTimestampSec'
  | 'sourceTimestampEndSec'
  | 'visualTimestampSec'
  | 'transcriptTimestampSec'
  | 'transcriptTimestampEndSec'
  | 'requiresReelCoverage'
  | 'mode'
  | 'query'
  | 'rewrittenQuery'
  | 'queries'
  | 'searchLimit'
  | 'rerankLimit'
  | 'shouldRerank'
  | 'reason'
>;

export type RagRetrievalFailureStage =
  | 'ACCESS_RESOLUTION'
  | 'EMBEDDING'
  | 'SEMANTIC_SEARCH'
  | 'HYDRATION'
  | 'RERANK';

export interface RagRetrievalQueryDiagnostics {
  queryOrdinal: number;
  mode: Exclude<RagRetrievalMode, 'NONE'>;
  includeTranscript: boolean;
  includeVisual: boolean;
  semanticCandidateCount: number;
  hydratedCandidateCount: number;
  returnedChunkCount: number;
}

export interface RagRetrievalExecutionDiagnostics {
  accessibleReelCount: number;
  accessibleReelIds: string[];
  accessibleReelIdsTruncated?: boolean;
  queryCount: number;
  queries: RagRetrievalQueryDiagnostics[];
  retrievedCount: number;
  rerankedCount: number;
  failedStage?: RagRetrievalFailureStage;
  errorName?: string;
  errorCode?: string;
  providerCategory?: StructuredProviderFailureCategory;
}

export interface RagMemorySelection {
  includeRecentHistory: boolean;
  includeConversationSummary: boolean;
  includeUserMemory: boolean;
  includeRetrievedChunks: boolean;
  reason: string;
}

export interface RagVerificationResult {
  passed: boolean;
  confidence: number;
  issues: string[];
  answerQualityPassed?: boolean;
  answerQualityIssues?: string[];
  requiresRevision: boolean;
  revisedInstruction?: string;
  supportedClaimMappings?: RagSupportedClaimMapping[];
  contradictions?: string[];
  diagnostics?: RagVerificationDiagnostics;
}

export interface RagSupportedClaimMapping {
  claim: string;
  evidenceIds: string[];
}

export interface RagUnsupportedClaimMapping {
  claim: string;
  reason: string;
}

export interface RagVerificationDiagnostics {
  providerStatus: 'NOT_CALLED' | 'SUCCESS' | 'ERROR';
  decisionSource:
    | 'NOT_REQUIRED'
    | 'LLM_PRIMARY'
    | 'LLM_ESCALATION'
    | 'EXACT_PROVENANCE'
    | 'FAIL_CLOSED';
  modelRole?: 'VERIFIER' | 'VERIFIER_ESCALATION';
  model?: string;
  escalated?: boolean;
  escalationReason?: string;
  providerPassed?: boolean;
  finalPassed: boolean;
  confidence: number;
  issues: string[];
  answerQualityPassed?: boolean;
  answerQualityIssues?: string[];
  requiresRevision: boolean;
  revisedInstruction?: string;
  supportedClaimMappings?: RagSupportedClaimMapping[];
  unsupportedClaimMappings?: RagUnsupportedClaimMapping[];
  contradictions?: string[];
  rawDecisionPassed?: boolean;
  rawMappingCount?: number;
  failureClass?:
    | 'NONE'
    | 'GROUNDING'
    | 'ANSWER_QUALITY'
    | 'GROUNDING_AND_QUALITY';
  qualityOnlyGroundingAccepted?: boolean;
  trustedAnswerClaimIdRepairApplied?: boolean;
  semanticCalls?: RagStructuredCallFailureDiagnostic[];
  exactProvenance: {
    supported: boolean;
    supportingEvidenceIndexes: number[];
  };
}

export interface RagContextSufficiencyResult {
  sufficient: boolean;
  confidence: number;

  availableEvidence: RagRequiredEvidence[];
  missingEvidence: RagRequiredEvidence[];
  /** Prompt-local evidence IDs that directly support answering the exact question. */
  supportedEvidenceIds?: string[];
  /** Authorized Reel sources expected by a comparison request but absent after selection. */
  missingReelIds?: string[];

  reason: string;
  userFacingReason?: string;

  recommendedAction: 'ANSWER' | 'REFUSE_NO_CONTEXT' | 'REWRITE_AND_RETRY';
  diagnostics?: RagContextSufficiencyDiagnostics;
}

export interface RagContextSufficiencyDiagnostics {
  providerStatus: 'NOT_CALLED' | 'SUCCESS' | 'ERROR';
  decisionSource:
    | 'DETERMINISTIC_NO_CONTEXT'
    | 'DETERMINISTIC_REEL_TITLE_MISMATCH'
    | 'DETERMINISTIC_REQUIRED_MODALITY'
    | 'DETERMINISTIC_COMPLETE_REEL_COVERAGE'
    | 'DETERMINISTIC_TRANSCRIPT_RANGE'
    | 'DETERMINISTIC_EVIDENCE_DISTANCE'
    | 'DETERMINISTIC_TRANSCRIPT_POINT'
    | 'DETERMINISTIC_MULTIMODAL_RANGE'
    | 'DETERMINISTIC_REQUIRED_TOOL'
    | 'LLM'
    | 'LLM_FALLBACK'
    | 'FAIL_CLOSED'
    | 'UNKNOWN';
  modelRole?: 'CONTEXT_SUFFICIENCY';
  model?: string;
  semanticCalls?: StructuredLlmCallDiagnostics[];
}

export interface RagCitationCoverageResult {
  mode: 'LLM' | 'DETERMINISTIC' | 'FALLBACK' | 'NOT_REQUIRED';
  coverage: number;
  factualClaimCount: number;
  supportedClaimCount: number;
  unsupportedClaims: string[];
  diagnostics?: RagCitationDiagnostics;
}

export interface RagCitationDiagnostics {
  decisionSource: 'NOT_REQUIRED' | 'LLM' | 'DETERMINISTIC' | 'FALLBACK';
  selectedEvidenceIds: string[];
  deterministicSupportingEvidenceIds: string[];
  /** Explicit mapping from prompt-local attribution IDs to canonical index IDs. */
  selectedEvidenceMappings?: RagCitationEvidenceMapping[];
  modelRole?: 'CITATION_ATTRIBUTION';
  model?: string;
  providerStatus?: 'SUCCESS' | 'ERROR' | 'NOT_CALLED';
  semanticCalls?: RagStructuredCallFailureDiagnostic[];
  errorCode?: string;
  providerCategory?: StructuredProviderFailureCategory;
}

export interface RagCitationEvidenceMapping {
  citationIndex: number;
  selectedEvidenceId: string;
  evidenceId: string;
}

export interface RagCitationAttemptDiagnostics {
  attempt: number;
  decisionSource: RagCitationDiagnostics['decisionSource'];
  coverage: number;
  selectedEvidenceIds: string[];
  selectedEvidenceMappings: RagCitationEvidenceMapping[];
  deterministicSupportingEvidenceIds: string[];
  providerStatus?: RagCitationDiagnostics['providerStatus'];
  model?: string;
  semanticCalls?: RagStructuredCallFailureDiagnostic[];
  errorCode?: string;
  providerCategory?: StructuredProviderFailureCategory;
}

export interface RagPersistedRouteDecision {
  intent: RagChatIntent;
  referenceTarget: RagReferenceTarget;
  reelQuestionType: RagReelQuestionType;
  transcriptRequestKind: RagTranscriptRequestKind;
  requiredEvidence: RagRequiredEvidence[];
  needsRetrieval: boolean;
  needsVerification: boolean;
  recommendationActionType?: RagRecommendationAction['type'];
  toolPlan?: RagToolPlan;
}

export interface RagDraftHistoryEntry {
  revision: number;
  source:
    | 'INITIAL'
    | 'VERIFIER_REVISION'
    | 'GROUNDED_VERIFIER_REVISION'
    | 'CITATION_REVISION';
  answer: string;
}

export interface RagAnswerClaim {
  claim: string;
  evidenceIds: string[];
}

export type RagAnswerGenerationMode =
  | 'SYNTHESIZED'
  | 'EXTRACTIVE_TRANSCRIPT_FALLBACK'
  | 'EXTRACTIVE_EVIDENCE_FALLBACK'
  | 'FAILURE_FALLBACK';

export type RagAnswerFallbackReason =
  | 'ANSWER_GENERATION_FAILURE'
  | 'UNUSABLE_SYNTHESIS';

export type RagFinalizationMode =
  | 'SYNTHESIZED'
  | 'SYNTHESIZED_GROUNDED'
  | 'EXTRACTIVE_TRANSCRIPT_FALLBACK'
  | 'EXTRACTIVE_EVIDENCE_FALLBACK'
  | 'FAILURE_FALLBACK';

export type RagCitation = AiRagCitation;

export interface RagChatWorkflowInput {
  message: string;
  userId: string;
  conversationId: string;
  memory?: AiChatMemoryContext;
  /** Shared Reel the user swipe-replied to; scopes "this reel" to it. */
  replyToReelId?: string;
  /** What the vision model saw in photos attached to this turn (untrusted data). */
  images?: RagImageContext[];
  /**
   * Component flags for this turn (ablation experiments). Absent means the process environment, which is
   * the defaults unless USE_* variables are set. Resolved and validated by the caller, never by the workflow.
   */
  experimentFlags?: RagExperimentFlags;
}

export interface RagGenerationEvidence {
  evidenceId: string;
  sourceId: string;
  reelId?: string;
  title?: string;
  evidenceType:
    | 'TRANSCRIPT'
    | 'VISUAL'
    | 'METADATA'
    | 'USER_MEMORY'
    | 'CONVERSATION_MEMORY';
  evidenceText: string;
  indexVersion?: string;
  startTime?: number | null;
  endTime?: number | null;
}

export interface RagChatWorkflowResult {
  answer: string;
  citations?: RagCitation[];
  recommendedReels?: AiRecommendedReel[];
  suggestedQueries?: string[];
  /** Present only when the turn ran with non-default component flags. */
  experiment?: {
    nonDefaultFlags: string[];
    skippedNodes: string[];
    langfuseTraceId?: string;
  };
}

export type RagStructuredCallFailureDiagnostic = Omit<
  StructuredLlmCallDiagnostics,
  'requestId'
>;

export interface RagWorkflowFailureDiagnostics {
  failedNode: string;
  errorName: string;
  errorCode?: string;
  causeCode?: string;
  semanticInconsistencyType?: RagRouterSemanticInconsistencyType;
  semanticInconsistencyDetails?: RagRouterSemanticInconsistencyDetails;
  semanticCalls?: RagStructuredCallFailureDiagnostic[];
}

export interface RagChatWorkflowState {
  userId: string;
  conversationId: string;
  userMessage: string;
  memory?: AiChatMemoryContext;
  replyToReelId?: string;
  /** Title of the Reel the answer is about when it was implied, not named or replied to. */
  impliedReelTitle?: string;
  images?: RagImageContext[];
  /** Effective component flags of this turn (the naive baseline already folded in). */
  experimentFlags?: RagExperimentFlags;

  accessibleReelIds?: string[];
  hasSharedReelContext?: boolean;

  route?: RagChatRouteDecision;
  retrievalPlan?: RagRetrievalPlan;
  retrievalRepairQuery?: string;

  retrievedChunks: ReelContextSearchResult[];
  rerankedChunks: ReelContextSearchResult[];
  retrievalReady?: boolean;

  recommendedReels?: AiRecommendedReel[];
  suggestedQueries?: string[];

  contextSufficiency?: RagContextSufficiencyResult;

  conversationMemory?: ConversationMemoryContext;
  userMemories?: RelevantUserMemoriesContext;
  memorySelection?: RagMemorySelection;
  /** Earlier chat messages picked for a question about the conversation, oldest first. */
  recalledMessages?: AiChatMessageContext[];
  /** A message that confidently answers the question, quoted back when the model cannot write an answer. */
  recallQuote?: AiChatMessageContext;
  memoryReady?: boolean;

  answer?: string;
  answerClaims?: RagAnswerClaim[];
  answerDiagnostics?: StructuredLlmCallDiagnostics[];
  generationEvidence?: RagGenerationEvidence[];
  answerGenerationMode?: RagAnswerGenerationMode;
  answerFallbackReason?: RagAnswerFallbackReason;
  verification?: RagVerificationResult;
  citations?: RagCitation[];
  citationCoverage?: RagCitationCoverageResult;
  citationDiagnostics?: RagCitationDiagnostics;
  groundedRevision?: {
    evidenceIds: string[];
    modelRole: 'ANSWER_REVISION';
    diagnostics?: StructuredLlmCallDiagnostics[];
  };
  draftHistory: RagDraftHistoryEntry[];
  draftRevision: number;
  citationAttempts: RagCitationAttemptDiagnostics[];
  nextDraftSource: RagDraftHistoryEntry['source'];
  finalFailureSource:
    | 'NONE'
    | 'NO_CONTEXT'
    | 'VERIFIER'
    | 'CITATION'
    | 'PROVIDER_ERROR'
    | 'WORKFLOW'
    | 'UNKNOWN';
  failureDiagnostics?: RagWorkflowFailureDiagnostics;

  retryCount: number;
  retrievalRetryCount: number;
  citationRetryCount: number;
  /** Epoch ms when the workflow started; drives the verification time budget. */
  workflowStartedAt?: number;
  retrievalExecution?: RagRetrievalExecutionDiagnostics;
  contextToolExecution?: RagContextToolExecutionDiagnostics;
}

export interface IRagChatWorkflow {
  execute(input: RagChatWorkflowInput): Promise<RagChatWorkflowResult>;
}
