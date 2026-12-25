import {
  RAG_INPUT_REFUSAL_MESSAGE,
  RefuseRagInputUseCase,
} from '@ai/application/use-cases/refuse-rag-input.use-case';
import { ClassifyRagInputUseCase } from '@ai/application/use-cases/classify-rag-input.use-case';
import type { IChatAdmission } from '@ai/domain/interfaces/chat-admission.interface';
import type {
  IRagChatWorkflow,
  RagChatWorkflowInput,
  RagCitation,
} from '@ai/domain/interfaces/rag-chat-workflow.interface';
import type { AiRecommendedReel } from '@common/ai/dtos/ask-question-response.dto';
import type { AiChatMemoryContext } from '@common/ai/interfaces/chat-memory-context.interface';
import { DEFAULT_IMAGE_ONLY_QUESTION } from '@common/ai/chat-image';
import type { AskQuestionImage } from '@common/ai/dtos/ask-question.dto';
import { formatRagImageHint } from '@ai/domain/services/rag-image-context';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DescribeChatImagesUseCase } from './describe-chat-images.use-case';
import type { IAiApplicationConfig } from '@ai/domain/interfaces/ai-application-config.interface';
import {
  baselineTurnAllowed,
  runAsBaselineTurn,
} from '@ai/domain/services/baseline-turn';

export interface StreamChatResult {
  answer: string;
  citations?: RagCitation[];
  recommendedReels?: AiRecommendedReel[];
  suggestedQueries?: string[];
  imageDescription?: string;
}

@Injectable()
export class StreamChatUseCase {
  private readonly logger = new Logger(StreamChatUseCase.name);

  constructor(
    @Inject('IRagChatWorkflow')
    private readonly ragChatWorkflow: IRagChatWorkflow,
    @Inject('IChatAdmission')
    private readonly chatAdmission: IChatAdmission,
    private readonly refuseRagInputUseCase: RefuseRagInputUseCase,
    @Optional()
    private readonly classifyRagInputUseCase?: ClassifyRagInputUseCase,
    @Optional()
    private readonly describeChatImagesUseCase?: DescribeChatImagesUseCase,
    @Optional()
    @Inject('IAiApplicationConfig')
    private readonly config?: IAiApplicationConfig,
  ) {}

  async execute(input: {
    message: string;
    userId: string;
    conversationId: string;
    memory?: AiChatMemoryContext;
    replyToReelId?: string;
    images?: AskQuestionImage[];
    /** Evaluation only; see baseline-turn.ts. */
    pipelineProfile?: 'v3';
  }): Promise<StreamChatResult> {
    const hasImages = (input.images?.length ?? 0) > 0;
    // A photo sent without words asks the one thing the bot is scoped to answer about photos.
    const message =
      input.message.trim() || (hasImages ? DEFAULT_IMAGE_ONLY_QUESTION : '');

    // Checked before admission: a refused message needs neither a model slot nor a place in the queue.
    const refusal = this.refuseRagInputUseCase.execute({ message });
    // The model-based check runs only when the pattern check let the message through,
    // so a message the patterns already refuse never costs a model call.
    const classification = refusal.refuse
      ? undefined
      : await this.classifyRagInputUseCase?.execute({ message });
    if (refusal.refuse || classification?.refuse) {
      this.logger.warn(
        `[Guardrail] mode=enforce blocked=true input=${[...refusal.codes, ...(classification?.codes ?? [])].join(',') || '-'}`,
      );
      return {
        answer: RAG_INPUT_REFUSAL_MESSAGE,
        citations: [],
        recommendedReels: [],
        suggestedQueries: [],
      };
    }

    // Reading a photo is a cloud vision call, not a local-model turn, so it runs before the
    // slot is taken: the scarce model slot is never held while a provider answers.
    if (hasImages && !this.describeChatImagesUseCase) {
      throw new Error('Image understanding is not configured');
    }
    const images = hasImages
      ? await this.describeChatImagesUseCase!.execute({
          userId: input.userId,
          images: input.images!,
        })
      : undefined;

    const baseline =
      input.pipelineProfile === 'v3' &&
      !!this.config &&
      baselineTurnAllowed((key) => this.config!.get<string>(key), input.userId);
    if (baseline) {
      this.logger.log(
        `[EvalOverride] profile=v3 conversationId=${input.conversationId}`,
      );
    }
    const turn = () =>
      this.ragChatWorkflow.execute({
        message,
        userId: input.userId,
        conversationId: input.conversationId,
        memory: input.memory,
        ...(input.replyToReelId ? { replyToReelId: input.replyToReelId } : {}),
        ...(images ? { images } : {}),
      } satisfies RagChatWorkflowInput);

    // The model server answers one request at a time, so a burst of turns would only queue
    // behind it until a model timeout. Admission turns the overflow away quickly instead.
    // The baseline scope opens inside the admitted work, so a queued turn keeps it.
    const result = await this.chatAdmission.run(() =>
      baseline ? runAsBaselineTurn(turn) : turn(),
    );

    const imageDescription = formatRagImageHint(images, 240);

    return {
      answer: result.answer,
      citations: result.citations ?? [],
      recommendedReels: result.recommendedReels ?? [],
      suggestedQueries: result.suggestedQueries ?? [],
      ...(imageDescription ? { imageDescription } : {}),
    };
  }
}
