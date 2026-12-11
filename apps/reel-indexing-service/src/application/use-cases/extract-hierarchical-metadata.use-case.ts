import type {
  ExtractedReelMetadata,
  ReelMetadataExtractionInput,
} from '@common/ai/interfaces/reel-metadata-extraction.interface';
import { describeThrown } from '@indexing/application/describe-thrown';
import type { ReelIndexJob } from '@common/processing/interfaces/reel-index-job.interface';
import type { TranscriptSection } from '@indexing/domain/entities/index-checkpoint.entity';
import type { IIndexingAiService } from '@indexing/domain/interfaces/ai-service.interface';
import { Inject, Injectable, Logger } from '@nestjs/common';

/** After this many failed calls in a row the job stops asking: the model is down or too slow for it. */
const MAX_CONSECUTIVE_FAILURES = 2;

export interface MetadataDegradation {
  reason: string;
  failedCalls: number;
  skippedCalls: number;
}

/**
 * The generated title, description and tags only fill gaps in what the creator wrote, so a failure of
 * this step (timeout, a cut-off answer, any error) never fails the index job. Calls run one at a time,
 * because the model behind them serves one request at a time and parallel calls only queue behind each
 * other until they time out.
 */
class MetadataCalls {
  private failed = 0;
  private skipped = 0;
  private consecutiveFailures = 0;
  private lastReason = '';

  constructor(
    private readonly ai: IIndexingAiService,
    private readonly job: ReelIndexJob,
    private readonly logger: Logger,
  ) {}

  async extract(
    input: ReelMetadataExtractionInput,
  ): Promise<ExtractedReelMetadata | undefined> {
    if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      this.skipped += 1;
      return undefined;
    }
    try {
      const metadata = await this.ai.extractReelMetadata(input);
      this.consecutiveFailures = 0;
      return metadata;
    } catch (error: unknown) {
      this.failed += 1;
      this.consecutiveFailures += 1;
      this.lastReason = describeThrown(error).slice(0, 300);
      this.logger.warn(
        `Metadata extraction failed for reel ${this.job.reelId}, indexing without generated metadata for this call: ${this.lastReason}`,
      );
      return undefined;
    }
  }

  degradation(): MetadataDegradation | undefined {
    if (this.failed === 0) return undefined;
    return {
      reason: this.lastReason,
      failedCalls: this.failed,
      skippedCalls: this.skipped,
    };
  }
}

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
    degraded?: MetadataDegradation;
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

    const calls = new MetadataCalls(this.ai, job, this.logger);
    const none: ExtractedReelMetadata = { tags: [] };

    if (sections.length <= 1 && transcript.length <= 6_000) {
      const extracted = await calls.extract({
        title: job.title,
        description: job.description,
        tags: job.tags,
        transcript,
      });
      return {
        metadata: this.withUserAuthority(job, extracted ?? none),
        sections,
        degraded: calls.degradation(),
      };
    }

    const summarized: TranscriptSection[] = [];
    for (const section of sections) {
      const metadata = await calls.extract({
        title: job.title,
        tags: job.tags,
        transcript: section.text.slice(0, 6_000),
        maxTags: 5,
      });
      const summary =
        metadata?.description?.trim() ||
        metadata?.title?.trim() ||
        section.text.slice(0, 500);
      summarized.push({ ...section, summary });
    }
    const rollup = summarized
      .map((section) => `Section ${section.index + 1}: ${section.summary}`)
      .join('\n')
      .slice(0, 6_000);

    const extracted = await calls.extract({
      title: job.title,
      description: job.description,
      tags: job.tags,
      transcript: rollup,
    });

    return {
      metadata: this.withUserAuthority(job, extracted ?? none),
      sections: summarized,
      degraded: calls.degradation(),
    };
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
