import { AnalyzeVisualFrameUseCase } from '@ai/application/use-cases/analyze-visual-frame.use-case';
import { BackfillUserMemoryEmbeddingsUseCase } from '@ai/application/use-cases/backfill-user-memory-embeddings.use-case';
import { BuildRagCitationsUseCase } from '@ai/application/use-cases/build-rag-citations.use-case';
import { BuildGroundedAnswerRevisionUseCase } from '@ai/application/use-cases/build-grounded-answer-revision.use-case';
import { CheckContextSufficiencyUseCase } from '@ai/application/use-cases/check-context-sufficiency.use-case';
import { ContextToolAgentUseCase } from '@ai/application/use-cases/context-tool-agent.use-case';
import { CountDocumentTokensUseCase } from '@ai/application/use-cases/count-document-tokens.use-case';
import { CreateNoContextAnswerUseCase } from '@ai/application/use-cases/create-no-context-answer.use-case';
import { ExtractReelMetadataUseCase } from '@ai/application/use-cases/extract-reel-metadata.use-case';
import { SuggestReelQuestionsUseCase } from '@ai/application/use-cases/suggest-reel-questions.use-case';
import { TranslateSubtitleCuesUseCase } from '@ai/application/use-cases/translate-subtitle-cues.use-case';
import { ExtractUserMemoriesFromTurnUseCase } from '@ai/application/use-cases/extract-user-memories-from-turn.use-case';
import { GenerateDraftAnswerUseCase } from '@ai/application/use-cases/generate-draft-answer.use-case';
import { GenerateEmbeddingUseCase } from '@ai/application/use-cases/generate-embedding.use-case';
import { GenerateEmbeddingBatchUseCase } from '@ai/application/use-cases/generate-embedding-batch.use-case';
import { GetConversationMemoryUseCase } from '@ai/application/use-cases/get-conversation-memory.use-case';
import { MessageEmbeddingCache } from '@ai/application/services/message-embedding-cache';
import { RecallConversationContextUseCase } from '@ai/application/use-cases/recall-conversation-context.use-case';
import { GetRelevantUserMemoriesUseCase } from '@ai/application/use-cases/get-relevant-user-memories.use-case';
import { HandleConversationTurnCompletedUseCase } from '@ai/application/use-cases/handle-conversation-turn-completed.use-case';
import { MemoryAgentUseCase } from '@ai/application/use-cases/memory-agent.use-case';
import { MemoryWriterAgentUseCase } from '@ai/application/use-cases/memory-writer-agent.use-case';
import { PlanRetrievalUseCase } from '@ai/application/use-cases/plan-retrieval.use-case';
import { QueryRouterAgentUseCase } from '@ai/application/use-cases/query-router-agent.use-case';
import { RerankRetrievedEvidenceUseCase } from '@ai/application/use-cases/rerank-retrieved-evidence.use-case';
import { ScoreTextRelevanceUseCase } from '@ai/application/use-cases/score-text-relevance.use-case';
import { RetrieveReelEvidenceUseCase } from '@ai/application/use-cases/retrieve-reel-evidence.use-case';
import { ReviewIndexQualityUseCase } from '@ai/application/use-cases/review-index-quality.use-case';
import { RewriteRetrievalQueryUseCase } from '@ai/application/use-cases/rewrite-retrieval-query.use-case';
import { BuildRagGuardrailSummaryUseCase } from '@ai/application/use-cases/build-rag-guardrail-summary.use-case';
import { BuildRagTraceSnapshotUseCase } from '@ai/application/use-cases/build-rag-trace-snapshot.use-case';
import { DescribeChatImagesUseCase } from '@ai/application/use-cases/describe-chat-images.use-case';
import { ClassifyRagInputUseCase } from '@ai/application/use-cases/classify-rag-input.use-case';
import { ScreenRagMemoryUseCase } from '@ai/application/use-cases/screen-rag-memory.use-case';
import { RefuseRagInputUseCase } from '@ai/application/use-cases/refuse-rag-input.use-case';
import { ScreenRagInputUseCase } from '@ai/application/use-cases/screen-rag-input.use-case';
import { ScreenRagResultUseCase } from '@ai/application/use-cases/screen-rag-result.use-case';
import { StreamChatUseCase } from '@ai/application/use-cases/stream-chat.use-case';
import { StreamFinalAnswerUseCase } from '@ai/application/use-cases/stream-final-answer.use-case';
import { TranscribeAudioBufferUseCase } from '@ai/application/use-cases/transcribe-audio-buffer.use-case';
import { TranscribeAudioUseCase } from '@ai/application/use-cases/transcribe-audio.use-case';
import { UpdateConversationMemoryUseCase } from '@ai/application/use-cases/update-conversation-memory.use-case';
import { UpsertUserMemoriesUseCase } from '@ai/application/use-cases/upsert-user-memories.use-case';
import { VerifierAgentUseCase } from '@ai/application/use-cases/verifier-agent.use-case';
import { AiApplicationConfigAdapter } from '@ai/infrastructure/adapters/ai-application-config.adapter';
import { ChatPromptBuilderAdapter } from '@ai/infrastructure/adapters/chat-prompt-builder.adapter';
import { CloudflareStructuredLlmAdapter } from '@ai/infrastructure/adapters/cloudflare-structured-llm.adapter';
import { CloudflareVisionAdapter } from '@ai/infrastructure/adapters/cloudflare-vision.adapter';
import { ContentServiceAdapter } from '@ai/infrastructure/adapters/content-service.adapter';
import { InProcessChatAdmissionAdapter } from '@ai/infrastructure/adapters/in-process-chat-admission.adapter';
import { ConversationTokenPublisherAdapter } from '@ai/infrastructure/adapters/conversation-token-publisher.adapter';
import { DeterministicRetrievalEngineAdapter } from '@ai/infrastructure/adapters/deterministic-retrieval-engine.adapter';
import { EvidenceDiversitySelector } from '@ai/infrastructure/adapters/evidence-diversity-selector';
import { OllamaConversationSummarizerAdapter } from '@ai/infrastructure/adapters/ollama-conversation-summarizer.adapter';
import { OllamaLlmAdapter } from '@ai/infrastructure/adapters/ollama-llm.adapter';
import { OllamaMemoryExtractorAdapter } from '@ai/infrastructure/adapters/ollama-memory-extractor.adapter';
import { GroqStructuredLlmAdapter } from '@ai/infrastructure/adapters/groq-structured-llm.adapter';
import { GroqTextClient } from '@ai/infrastructure/adapters/groq-text.client';
import { HybridStructuredLlmAdapter } from '@ai/infrastructure/adapters/hybrid-structured-llm.adapter';
import { OllamaStructuredLlmAdapter } from '@ai/infrastructure/adapters/ollama-structured-llm.adapter';
import { OllamaTextClient } from '@ai/infrastructure/adapters/ollama-text.client';
import { OllamaToolCallingLlmAdapter } from '@ai/infrastructure/adapters/ollama-tool-calling-llm.adapter';
import { CloudflareTranscriptionAdapter } from '@ai/infrastructure/adapters/cloudflare-transcription.adapter';
import { GroqTranscriptionAdapter } from '@ai/infrastructure/adapters/groq-transcription.adapter';
import { SharedReelEvidenceProbeAdapter } from '@ai/infrastructure/adapters/shared-reel-evidence-probe.adapter';
import { RemoteEvidenceAnswerCheckAdapter } from '@ai/infrastructure/adapters/remote-evidence-answer-check.adapter';
import { FallbackVisionAdapter } from '@ai/infrastructure/adapters/fallback-vision.adapter';
import { GroqVisionAdapter } from '@ai/infrastructure/adapters/groq-vision.adapter';
import { LangGraphRagChatWorkflowAdapter } from '@ai/infrastructure/adapters/langgraph-rag-chat-workflow.adapter';
import { OllamaVisionAdapter } from '@ai/infrastructure/adapters/ollama-vision.adapter';
import { ReelSemanticIndexAdapter } from '@ai/infrastructure/adapters/reel-semantic-index.adapter';
import { RetrievalAgentPolicyAdapter } from '@ai/infrastructure/adapters/retrieval-agent-policy.adapter';
import { StructuredLlmCitationAttributionAdapter } from '@ai/infrastructure/adapters/structured-llm-citation-attribution.adapter';
import { TeiEmbeddingAdapter } from '@ai/infrastructure/adapters/tei-embedding.adapter';
import { TeiRerankerAdapter } from '@ai/infrastructure/adapters/tei-reranker.adapter';
import { AccountDataController } from '@ai/infrastructure/controller/account-data.controller';
import { AiController } from '@ai/infrastructure/controller/ai.controller';
import { PurgeAccountDataUseCase } from '@ai/application/use-cases/purge-account-data.use-case';
import { PrismaAccountDataRepository } from '@ai/infrastructure/repositories/prisma-account-data.repository';
import { IndexQualityAgentController } from '@ai/infrastructure/controllers/index-quality-agent.controller';
import { PrismaService } from '@ai/infrastructure/prisma/prisma.service';
import { PrismaConversationMemoryRepository } from '@ai/infrastructure/repositories/prisma-conversation-memory.repository';
import { LangfuseRagHierarchyShadowObservationRepository } from '@ai/infrastructure/repositories/langfuse-rag-hierarchy-shadow-observation.repository';
import { PrismaUserMemoryRepository } from '@ai/infrastructure/repositories/prisma-user-memory.repository';
import { R2AudioStorageService } from '@ai/infrastructure/services/r2-audio-storage.service';
import { R2ChatImageStorageService } from '@ai/infrastructure/services/r2-chat-image-storage.service';
import { GroqKeyPool } from '@ai/infrastructure/services/groq-key-pool.service';
import { LangfuseTracingService } from '@ai/infrastructure/services/langfuse-tracing.service';
import { REEL_INDEX_QUERY_QUEUE } from '@common/processing/interfaces/semantic-index.interface';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ClientsModule.registerAsync([
      {
        name: 'CONTENT_RMQ',
        useFactory: (config: ConfigService) => {
          const heartbeat = Number(
            config.get<string>('RABBITMQ_HEARTBEAT_SECONDS') ?? '300',
          );

          return {
            transport: Transport.RMQ,
            options: {
              urls: [config.getOrThrow<string>('RABBITMQ_URL')],
              queue: 'content_queue',
              queueOptions: { durable: true },
              heartbeat:
                Number.isFinite(heartbeat) && heartbeat > 0 ? heartbeat : 300,
              retryAttempts: 10,
              retryDelay: 3000,
            },
          };
        },
        inject: [ConfigService],
      },
      {
        name: 'CONVERSATION_RMQ',
        useFactory: (config: ConfigService) => {
          const heartbeat = Number(
            config.get<string>('RABBITMQ_HEARTBEAT_SECONDS') ?? '300',
          );

          return {
            transport: Transport.RMQ,
            options: {
              urls: [config.getOrThrow<string>('RABBITMQ_URL')],
              queue: 'conversation_queue',
              queueOptions: { durable: true },
              heartbeat:
                Number.isFinite(heartbeat) && heartbeat > 0 ? heartbeat : 300,
              retryAttempts: 10,
              retryDelay: 3000,
            },
          };
        },
        inject: [ConfigService],
      },
      {
        name: 'INDEX_RMQ',
        useFactory: (config: ConfigService) => ({
          transport: Transport.RMQ,
          options: {
            urls: [config.getOrThrow<string>('RABBITMQ_URL')],
            queue: REEL_INDEX_QUERY_QUEUE,
            queueOptions: { durable: true },
            retryAttempts: 3,
            retryDelay: 1_000,
          },
        }),
        inject: [ConfigService],
      },
      {
        name: 'MONITORING_SERVICE_RMQ',
        useFactory: (config: ConfigService) => {
          const heartbeat = Number(
            config.get<string>('RABBITMQ_HEARTBEAT_SECONDS') ?? '300',
          );

          return {
            transport: Transport.RMQ,
            options: {
              urls: [config.getOrThrow<string>('RABBITMQ_URL')],
              queue: 'monitoring_queue',
              queueOptions: { durable: true },
              heartbeat:
                Number.isFinite(heartbeat) && heartbeat > 0 ? heartbeat : 300,
              retryAttempts: 10,
              retryDelay: 3000,
            },
          };
        },
        inject: [ConfigService],
      },
    ]),
  ],
  controllers: [
    AiController,
    IndexQualityAgentController,
    AccountDataController,
  ],
  providers: [
    PrismaService,
    LangfuseTracingService,
    EvidenceDiversitySelector,
    TeiRerankerAdapter,
    GroqKeyPool,
    GroqTextClient,
    GroqStructuredLlmAdapter,
    CloudflareStructuredLlmAdapter,
    OllamaStructuredLlmAdapter,
    OllamaTextClient,

    StreamChatUseCase,
    DescribeChatImagesUseCase,
    GenerateEmbeddingUseCase,
    GenerateEmbeddingBatchUseCase,
    CountDocumentTokensUseCase,
    TranscribeAudioUseCase,
    TranscribeAudioBufferUseCase,
    AnalyzeVisualFrameUseCase,

    GetRelevantUserMemoriesUseCase,
    RecallConversationContextUseCase,
    MessageEmbeddingCache,
    ExtractUserMemoriesFromTurnUseCase,
    UpsertUserMemoriesUseCase,
    HandleConversationTurnCompletedUseCase,
    GetConversationMemoryUseCase,
    UpdateConversationMemoryUseCase,
    PurgeAccountDataUseCase,
    BackfillUserMemoryEmbeddingsUseCase,

    QueryRouterAgentUseCase,
    ContextToolAgentUseCase,
    PlanRetrievalUseCase,
    RetrieveReelEvidenceUseCase,
    RerankRetrievedEvidenceUseCase,
    ScoreTextRelevanceUseCase,
    RewriteRetrievalQueryUseCase,
    MemoryAgentUseCase,
    GenerateDraftAnswerUseCase,
    StreamFinalAnswerUseCase,
    VerifierAgentUseCase,
    CheckContextSufficiencyUseCase,
    CreateNoContextAnswerUseCase,
    BuildRagCitationsUseCase,
    BuildGroundedAnswerRevisionUseCase,
    BuildRagTraceSnapshotUseCase,
    ScreenRagInputUseCase,
    RefuseRagInputUseCase,
    ClassifyRagInputUseCase,
    ScreenRagMemoryUseCase,
    ScreenRagResultUseCase,
    BuildRagGuardrailSummaryUseCase,
    MemoryWriterAgentUseCase,
    ExtractReelMetadataUseCase,
    SuggestReelQuestionsUseCase,
    TranslateSubtitleCuesUseCase,
    ReviewIndexQualityUseCase,

    {
      provide: 'IAiApplicationConfig',
      useClass: AiApplicationConfigAdapter,
    },
    {
      provide: 'IRetrievalAgentPolicy',
      useClass: RetrievalAgentPolicyAdapter,
    },
    {
      provide: 'IContextToolAgentPolicy',
      useExisting: 'IRetrievalAgentPolicy',
    },
    {
      provide: 'ISharedReelEvidenceProbe',
      useClass: SharedReelEvidenceProbeAdapter,
    },
    {
      provide: 'IEvidenceAnswerCheck',
      useClass: RemoteEvidenceAnswerCheckAdapter,
    },
    {
      provide: 'IRetrievalEngine',
      useClass: DeterministicRetrievalEngineAdapter,
    },
    {
      provide: 'IEmbeddingService',
      useClass: TeiEmbeddingAdapter,
    },
    {
      provide: 'ITranscriptionService',
      useClass:
        process.env.AI_TRANSCRIPTION_PROVIDER === 'cloudflare'
          ? CloudflareTranscriptionAdapter
          : GroqTranscriptionAdapter,
    },
    {
      provide: 'IVisionService',
      useClass:
        process.env.AI_VISION_PROVIDER === 'ollama'
          ? OllamaVisionAdapter
          : process.env.AI_VISION_PROVIDER === 'groq'
            ? GroqVisionAdapter
            : process.env.AI_VISION_FALLBACK_PROVIDER === 'groq'
              ? FallbackVisionAdapter
              : CloudflareVisionAdapter,
    },
    {
      provide: 'IAudioStorageService',
      useClass: R2AudioStorageService,
    },
    {
      provide: 'IChatImageStorageService',
      useClass: R2ChatImageStorageService,
    },
    {
      provide: 'ILlmService',
      useClass: OllamaLlmAdapter,
    },
    {
      provide: 'IContentService',
      useClass: ContentServiceAdapter,
    },
    {
      provide: 'IRerankerService',
      useExisting: TeiRerankerAdapter,
    },
    {
      provide: 'ITextRelevanceScorer',
      useExisting: TeiRerankerAdapter,
    },
    {
      provide: 'IReelSemanticIndexService',
      useClass: ReelSemanticIndexAdapter,
    },
    {
      provide: 'IChatTokenPublisher',
      useClass: ConversationTokenPublisherAdapter,
    },
    {
      provide: 'IUserMemoryRepository',
      useClass: PrismaUserMemoryRepository,
    },
    {
      provide: 'IRagHierarchyShadowObservationRepository',
      useClass: LangfuseRagHierarchyShadowObservationRepository,
    },
    {
      provide: 'IMemoryExtractorService',
      useClass: OllamaMemoryExtractorAdapter,
    },
    {
      provide: 'IConversationMemoryRepository',
      useClass: PrismaConversationMemoryRepository,
    },
    {
      provide: 'IAccountDataRepository',
      useClass: PrismaAccountDataRepository,
    },
    {
      provide: 'IConversationSummarizerService',
      useClass: OllamaConversationSummarizerAdapter,
    },
    {
      provide: 'IStructuredLlmService',
      useClass: HybridStructuredLlmAdapter,
    },
    {
      provide: 'IToolCallingLlmService',
      useClass: OllamaToolCallingLlmAdapter,
    },
    {
      provide: 'ICitationAttributionService',
      useClass: StructuredLlmCitationAttributionAdapter,
    },
    {
      provide: 'IChatPromptBuilder',
      useClass: ChatPromptBuilderAdapter,
    },
    { provide: 'IChatAdmission', useClass: InProcessChatAdmissionAdapter },
    {
      provide: 'IRagChatWorkflow',
      useClass: LangGraphRagChatWorkflowAdapter,
    },
  ],
})
export class AiServiceModule {}
