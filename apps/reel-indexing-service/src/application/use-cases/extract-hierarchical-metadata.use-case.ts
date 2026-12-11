import type { ExtractedReelMetadata } from '@common/ai/interfaces/reel-metadata-extraction.interface';
import type { ReelIndexJob } from '@common/processing/interfaces/reel-index-job.interface';
import type { TranscriptSection } from '@indexing/domain/entities/index-checkpoint.entity';
import type { IIndexingAiService } from '@indexing/domain/interfaces/ai-service.interface';
import { Inject, Injectable, Logger } from '@nestjs/common';

@Injectable()
export class ExtractHierarchicalMetadataUseCase {
  private readonly logger = new Logger(ExtractHierarchicalMetadataUseCase.name);

  constructor(
    @Inject('IIndexingAiService') private readonly ai: IIndexingAiService,
  ) {}

  async execute(
    job: ReelIndexJob,
    transcript: string | undefined,
    sections: TranscriptSection[],
  ): Promise<{
    metadata: ExtractedReelMetadata;
    sections: TranscriptSection[];
  }> {
    if (this.hasStrongUserMetadata(job)) {
      return {
        metadata: this.userMetadata(job),
        sections,
      };
    }

    if (!transcript?.trim()) {
      return {
        metadata: this.userMetadata(job),
        sections,
      };
    }

    if (sections.length <= 1 && transcript.length <= 6_000) {
      return {
        metadata: this.withUserAuthority(
          job,
          await this.extractOrFallback(job, {
            title: job.title,
            description: job.description,
            tags: job.tags,
            transcript,
          }),
        ),
        sections,
      };
    }

    const summarized = await Promise.all(
      sections.map(async (section) => {
        const metadata = await this.extractOrFallback(job, {
          title: job.title,
          tags: job.tags,
          transcript: section.text.slice(0, 6_000),
          maxTags: 5,
        });
        const summary =
          metadata.description?.trim() ||
          metadata.title?.trim() ||
          section.text.slice(0, 500);
        return { ...section, summary };
      }),
    );
    const rollup = summarized
      .map((section) => `Section ${section.index + 1}: ${section.summary}`)
      .join('\n')
      .slice(0, 6_000);

    return {
      metadata: this.withUserAuthority(
        job,
        await this.extractOrFallback(job, {
          title: job.title,
          description: job.description,
          tags: job.tags,
          transcript: rollup,
        }),
      ),
      sections: summarized,
    };
  }

  // The AI title, description and tags only fill gaps in what the creator wrote,
  // so a failed call (model timeout, cut-off answer) must not fail the index job.
  private async extractOrFallback(
    job: ReelIndexJob,
    input: Parameters<IIndexingAiService['extractReelMetadata']>[0],
  ): Promise<ExtractedReelMetadata> {
    try {
      return await this.ai.extractReelMetadata(input);
    } catch (error) {
      const reason = (error as { message?: unknown } | null)?.message;
      this.logger.warn(
        `Metadata extraction failed for reel ${job.reelId}, indexing without it: ${String(reason ?? error).slice(0, 300)}`,
      );
      return { tags: [] };
    }
  }

  private hasStrongUserMetadata(job: ReelIndexJob): boolean {
    return Boolean(
      (job.title?.trim().length ?? 0) >= 8 &&
      (job.description?.trim().length ?? 0) >= 40 &&
      job.tags.filter((tag) => tag.trim().length > 0).length >= 3,
    );
  }

  private userMetadata(job: ReelIndexJob): ExtractedReelMetadata {
    return {
      title: job.title?.trim() || undefined,
      description: job.description?.trim() || undefined,
      tags: [...new Set(job.tags.map((tag) => tag.trim()).filter(Boolean))],
    };
  }

  private withUserAuthority(
    job: ReelIndexJob,
    extracted: ExtractedReelMetadata,
  ): ExtractedReelMetadata {
    return {
      // Creator-authored title/description remain authoritative. AI-derived
      // values fill missing fields but never silently rewrite user metadata.
      title: job.title?.trim() || extracted.title?.trim() || undefined,
      description:
        job.description?.trim() || extracted.description?.trim() || undefined,
      tags: [
        ...new Set(
          [...job.tags, ...extracted.tags]
            .map((tag) => tag.trim())
            .filter(Boolean),
        ),
      ],
    };
  }
}
