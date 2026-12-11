import type { ReelIndexJob } from '@common/processing/interfaces/reel-index-job.interface';
import type { TranscriptSection } from '@indexing/domain/entities/index-checkpoint.entity';
import type { IIndexingAiService } from '@indexing/domain/interfaces/ai-service.interface';
import { Logger } from '@nestjs/common';
import { ExtractHierarchicalMetadataUseCase } from './extract-hierarchical-metadata.use-case';

// The AI service answers an RPC failure with a plain object, not an Error.
const timeout = {
  statusCode: 500,
  message: 'Structured completion timed out (model=gemma4, timeoutMs=60000)',
};
const truncated = {
  statusCode: 500,
  message:
    'Structured completion was truncated (model=gemma4, maxTokens=512, finishReason=length)',
};

const job = {
  reelId: 'reel-1',
  title: 'My talk',
  tags: ['creator-tag'],
} as unknown as ReelIndexJob;
const section = (index: number, text = `text of section ${index}`) =>
  ({ index, text }) as unknown as TranscriptSection;
const sections = (n: number) =>
  Array.from({ length: n }, (_, index) => section(index));

describe('ExtractHierarchicalMetadataUseCase', () => {
  let warn: jest.SpyInstance;
  const setup = () => {
    const extractReelMetadata = jest.fn();
    const useCase = new ExtractHierarchicalMetadataUseCase({
      extractReelMetadata,
    } as unknown as IIndexingAiService);
    return { useCase, extractReelMetadata };
  };

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  describe('when the AI calls succeed', () => {
    it('adds generated tags to the creator metadata for a short transcript', async () => {
      const { useCase, extractReelMetadata } = setup();
      extractReelMetadata.mockResolvedValue({
        title: 'Generated title',
        description: 'Generated description',
        tags: ['ai-tag'],
      });

      const result = await useCase.execute(job, 'a short transcript', []);

      expect(result.degraded).toBeUndefined();
      expect(result.metadata).toEqual({
        title: 'My talk',
        description: 'Generated description',
        tags: ['creator-tag', 'ai-tag'],
      });
      expect(warn).not.toHaveBeenCalled();
    });

    it('summarises each section, then rolls them up', async () => {
      const { useCase, extractReelMetadata } = setup();
      extractReelMetadata
        .mockResolvedValueOnce({ description: 'first', tags: [] })
        .mockResolvedValueOnce({ description: 'second', tags: [] })
        .mockResolvedValueOnce({ description: 'whole talk', tags: ['ai-tag'] });

      const result = await useCase.execute(job, 'long', sections(2));

      expect(result.degraded).toBeUndefined();
      expect(result.sections.map((s) => s.summary)).toEqual([
        'first',
        'second',
      ]);
      expect(result.metadata.description).toBe('whole talk');
      expect(extractReelMetadata).toHaveBeenCalledTimes(3);
    });

    it('does not call the AI when the creator metadata is complete', async () => {
      const { useCase, extractReelMetadata } = setup();
      const strong = {
        ...job,
        title: 'A complete title',
        description: 'A description that is well over forty characters long.',
        tags: ['a', 'b', 'c'],
      } as unknown as ReelIndexJob;

      const result = await useCase.execute(strong, 'transcript', []);

      expect(extractReelMetadata).not.toHaveBeenCalled();
      expect(result.degraded).toBeUndefined();
    });
  });

  describe.each([
    ['times out', timeout],
    ['is cut off at the token limit', truncated],
    ['throws an Error', new Error('connection reset')],
  ])('when a call %s', (_name, failure) => {
    it('indexes with the creator metadata, logs the error text and reports it', async () => {
      const { useCase, extractReelMetadata } = setup();
      extractReelMetadata.mockRejectedValue(failure);

      const result = await useCase.execute(job, 'a short transcript', []);

      expect(result.metadata).toEqual({
        title: 'My talk',
        description: undefined,
        tags: ['creator-tag'],
      });
      expect(result.degraded).toMatchObject({
        failedCalls: 1,
        skippedCalls: 0,
      });
      const text = failure instanceof Error ? failure.message : failure.message;
      expect(result.degraded?.reason).toContain(text);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain(text);
      expect(String(warn.mock.calls[0][0])).toContain('reel-1');
    });

    it('still returns every section, with the transcript excerpt as its summary', async () => {
      const { useCase, extractReelMetadata } = setup();
      extractReelMetadata.mockRejectedValue(failure);

      const result = await useCase.execute(job, 'long', sections(3));

      expect(result.sections.map((s) => s.summary)).toEqual([
        'text of section 0',
        'text of section 1',
        'text of section 2',
      ]);
      expect(result.degraded).toBeDefined();
    });
  });

  describe('calls to the model', () => {
    it('run one at a time', async () => {
      const { useCase, extractReelMetadata } = setup();
      let running = 0;
      let peak = 0;
      extractReelMetadata.mockImplementation(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        return { description: 'summary', tags: [] };
      });

      await useCase.execute(job, 'long', sections(6));

      expect(extractReelMetadata).toHaveBeenCalledTimes(7);
      expect(peak).toBe(1);
    });

    it('stop after two failures in a row, so a slow model does not cost a timeout per section', async () => {
      const { useCase, extractReelMetadata } = setup();
      extractReelMetadata.mockRejectedValue(timeout);

      const result = await useCase.execute(job, 'long', sections(5));

      // 2 failed attempts, then 3 sections and the roll-up are skipped without a call
      expect(extractReelMetadata).toHaveBeenCalledTimes(2);
      expect(result.degraded).toMatchObject({
        failedCalls: 2,
        skippedCalls: 4,
      });
      expect(warn).toHaveBeenCalledTimes(2);
      expect(result.sections).toHaveLength(5);
    });

    it('carry on after a single failure', async () => {
      const { useCase, extractReelMetadata } = setup();
      extractReelMetadata
        .mockRejectedValueOnce(truncated)
        .mockResolvedValue({ description: 'summary', tags: ['ai-tag'] });

      const result = await useCase.execute(job, 'long', sections(3));

      expect(extractReelMetadata).toHaveBeenCalledTimes(4);
      expect(result.degraded).toMatchObject({
        failedCalls: 1,
        skippedCalls: 0,
      });
      expect(result.sections.map((s) => s.summary)).toEqual([
        'text of section 0',
        'summary',
        'summary',
      ]);
      expect(result.metadata.tags).toContain('ai-tag');
    });
  });
});
