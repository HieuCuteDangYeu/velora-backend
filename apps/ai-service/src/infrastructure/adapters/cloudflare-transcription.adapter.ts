import type {
  ITranscriptionService,
  TranscriptionOptions,
} from '@ai/domain/interfaces/transcription.service.interface';
import {
  removeStretchedSignOffs,
  removeTranscriptionArtifacts,
  stripTranscriptionArtifactsFromText,
} from '@ai/domain/services/transcription-artifacts';
import type { TranscriptionResult } from '@common/ai/interfaces/transcription-result.interface';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

interface CloudflareWord {
  word?: unknown;
  start?: unknown;
  end?: unknown;
}

interface CloudflareSegment {
  start?: unknown;
  end?: unknown;
  text?: unknown;
  words?: unknown;
}

interface CloudflareTranscriptionResponse {
  success?: boolean;
  errors?: Array<{ message?: string } | string>;
  result?: {
    text?: string;
    transcription_info?: { language?: string };
    segments?: unknown;
  };
}

type TimedItem = { id: number; start: number; end: number; text: string };

// Detected language (code or name) of scripts that put no spaces between words.
const UNSPACED_LANGUAGE =
  /^(zh|ja|th|lo|km|my|yue|chinese|japanese|thai|lao|khmer|burmese)/iu;

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * Transcription on Cloudflare Workers AI (@cf/openai/whisper-large-v3-turbo), the
 * same Whisper model Groq serves. It is chosen with AI_TRANSCRIPTION_PROVIDER=cloudflare;
 * set INDEX_TRANSCRIPTION_PROVIDER, AI_TRANSCRIPTION_MODEL and AI_TRANSCRIPTION_VERSION
 * with it, because they are stored as the transcript's identity.
 *
 * Word times come back inside each segment (`segments[].words`), and the schema does
 * not promise them, so coarse segments are the fallback. Retries are the caller's
 * job (the indexer retries a segment with a pause), so there is one request here.
 */
@Injectable()
export class CloudflareTranscriptionAdapter implements ITranscriptionService {
  private readonly endpoint: string;
  private readonly apiToken: string;
  private readonly model: string;
  private readonly version: string;
  private readonly timeoutMs: number;

  constructor(private readonly config: ConfigService) {
    const accountId = this.config.getOrThrow<string>('CLOUDFLARE_ACCOUNT_ID');
    this.apiToken = this.config.getOrThrow<string>('CLOUDFLARE_API_TOKEN');
    this.model = this.config.getOrThrow<string>('AI_TRANSCRIPTION_MODEL');
    this.version =
      this.config.get<string>('AI_TRANSCRIPTION_VERSION')?.trim() ||
      'cloudflare-whisper-v1';
    const timeout = Number(
      this.config.get<string>('AI_TRANSCRIPTION_TIMEOUT_MS'),
    );
    this.timeoutMs =
      Number.isFinite(timeout) && timeout > 0 ? Math.round(timeout) : 120_000;
    this.endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${this.model}`;
  }

  async transcribeAudio(
    audioBuffer: Buffer,
    options?: TranscriptionOptions,
  ): Promise<TranscriptionResult> {
    const body: Record<string, unknown> = {
      audio: audioBuffer.toString('base64'),
      task: 'transcribe',
    };
    const language = this.config
      .get<string>('AI_TRANSCRIPTION_LANGUAGE')
      ?.trim();
    if (language) body['language'] = language;
    if (options?.initialPrompt?.trim()) {
      body['initial_prompt'] = options.initialPrompt.trim().slice(0, 2_000);
    }
    this.addOptionalDecoding(body);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref();
    let raw: string;
    let status: number;
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      status = response.status;
      raw = await response.text();
      if (!response.ok) {
        throw new Error(
          `Cloudflare transcription failed with status ${status}: ${raw.slice(0, 500)}`,
        );
      }
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        throw new Error(
          `Cloudflare transcription request timed out after ${this.timeoutMs}ms`,
        );
      }
      throw error instanceof Error && error.message === 'fetch failed'
        ? new Error(`fetch failed: ${this.causeOf(error)}`)
        : error;
    } finally {
      clearTimeout(timer);
    }

    let payload: CloudflareTranscriptionResponse;
    try {
      payload = JSON.parse(raw) as CloudflareTranscriptionResponse;
    } catch {
      throw new Error(
        `Cloudflare transcription returned invalid JSON (status ${status}): ${raw.slice(0, 200)}`,
      );
    }
    if (payload.success === false || !payload.result) {
      const messages = (payload.errors ?? [])
        .map((item) => (typeof item === 'string' ? item : item.message))
        .filter(Boolean)
        .join('; ');
      throw new Error(
        `Cloudflare transcription failed: ${messages || 'no result in the response'}`,
      );
    }

    const detected = payload.result.transcription_info?.language?.trim();
    const { words, segments } = this.timedItems(
      payload.result.segments,
      !UNSPACED_LANGUAGE.test(
        detected ?? this.config.get<string>('AI_TRANSCRIPTION_LANGUAGE') ?? '',
      ),
    );
    const timed = removeStretchedSignOffs(words, payload.result.text ?? '');
    const text = stripTranscriptionArtifactsFromText(timed.text);
    const cleaned = removeTranscriptionArtifacts(
      words.length > 0 ? timed.words : segments,
    );
    return {
      text,
      detectedLanguage: detected ? detected.toLowerCase() : undefined,
      segments: cleaned.length > 0 ? cleaned : undefined,
      wordCount: text ? text.split(/\s+/u).length : 0,
      provider: 'cloudflare',
      model: this.model,
      version: this.version,
    };
  }

  // Sent only when set, so the model defaults apply otherwise.
  private addOptionalDecoding(body: Record<string, unknown>): void {
    const vad = this.config.get<string>('AI_TRANSCRIPTION_VAD_FILTER');
    if (vad === 'true' || vad === 'false') body['vad_filter'] = vad === 'true';
    const previous = this.config.get<string>(
      'AI_TRANSCRIPTION_CONDITION_ON_PREVIOUS_TEXT',
    );
    if (previous === 'true' || previous === 'false') {
      body['condition_on_previous_text'] = previous === 'true';
    }
    const silence = Number(
      this.config.get<string>(
        'AI_TRANSCRIPTION_HALLUCINATION_SILENCE_THRESHOLD',
      ),
    );
    if (Number.isFinite(silence) && silence > 0) {
      body['hallucination_silence_threshold'] = silence;
    }
  }

  // Whisper starts every word with a space (" of"); a token without one continues the previous word
  // ("-one", ".com", ",200", "'s"). Dropping that space made "twenty-one" two words, and the index
  // validator then rejected the section whose evidence read "twenty -one". Languages written without
  // spaces keep one entry per token.
  private timedItems(
    value: unknown,
    joinUnspaced: boolean,
  ): {
    words: TimedItem[];
    segments: TimedItem[];
  } {
    const words: TimedItem[] = [];
    const segments: TimedItem[] = [];
    if (!Array.isArray(value)) return { words, segments };
    for (const item of value as CloudflareSegment[]) {
      if (!item || typeof item !== 'object') continue;
      const text = typeof item.text === 'string' ? item.text.trim() : '';
      if (finite(item.start) && finite(item.end) && text) {
        segments.push({
          id: segments.length,
          start: item.start,
          end: item.end,
          text,
        });
      }
      if (!Array.isArray(item.words)) continue;
      let first = true;
      for (const word of item.words as CloudflareWord[]) {
        const raw = typeof word?.word === 'string' ? word.word : '';
        const spoken = raw.trim();
        if (finite(word?.start) && finite(word?.end) && spoken) {
          const previous = words[words.length - 1];
          if (joinUnspaced && !first && previous && !/^\s/u.test(raw)) {
            previous.text += spoken;
            previous.end = word.end;
            continue;
          }
          first = false;
          words.push({
            id: words.length,
            start: word.start,
            end: word.end,
            text: spoken,
          });
        }
      }
    }
    return { words, segments };
  }

  // Node reports a network failure only as "fetch failed"; the reason is in `cause`.
  private causeOf(error: Error): string {
    const cause = (error as { cause?: { code?: string; message?: string } })
      .cause;
    return cause?.code || cause?.message || 'no further detail';
  }
}
