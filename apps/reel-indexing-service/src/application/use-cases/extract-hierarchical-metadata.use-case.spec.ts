import type { ReelIndexJob } from '@common/processing/interfaces/reel-index-job.interface';
import type { TranscriptSection } from '@indexing/domain/entities/index-checkpoint.entity';
import type { IIndexingAiService } from '@indexing/domain/interfaces/ai-service.interface';
import { ExtractHierarchicalMetadataUseCase } from './extract-hierarchical-metadata.use-case';

describe('ExtractHierarchicalMetadataUseCase when the AI call fails', () => {
  // The AI RPC rejects with a plain object, not an Error.
  const timeout = {
    statusCode: 500,
    message: 'Structured completion timed out',
  };
  const job = {
    reelId: 'reel-1',
    title: 'My talk',
    tags: ['creator-tag'],
  } as unknown as ReelIndexJob;
  const section = (index: number, text: string) =>
    ({ index, text }) as unknown as TranscriptSection;
  const setup = () => {
    const extractReelMetadata = jest.fn();
    const useCase = new ExtractHierarchicalMetadataUseCase({
      extractReelMetadata,
    } as unknown as IIndexingAiService);
    return { useCase, extractReelMetadata };
  };

  it('keeps the creator metadata for a short transcript', async () => {
    const { useCase, extractReelMetadata } = setup();
    extractReelMetadata.mockRejectedValue(timeout);

    const result = await useCase.execute(job, 'a short transcript', []);

    expect(result.metadata).toEqual({
      title: 'My talk',
      description: undefined,
      tags: ['creator-tag'],
    });
  });

  it('uses the transcript excerpt for a failed section and still rolls up', async () => {
    const { useCase, extractReelMetadata } = setup();
    extractReelMetadata
      .mockRejectedValueOnce(timeout)
      .mockResolvedValueOnce({ description: 'second summary', tags: [] })
      .mockResolvedValueOnce({ description: 'whole talk', tags: ['ai-tag'] });

    const result = await useCase.execute(job, 'long transcript', [
      section(0, 'first section text'),
      section(1, 'second section text'),
    ]);

    expect(result.sections.map((s) => s.summary)).toEqual([
      'first section text',
      'second summary',
    ]);
    expect(result.metadata).toEqual({
      title: 'My talk',
      description: 'whole talk',
      tags: ['creator-tag', 'ai-tag'],
    });
  });

  it('finishes when every call fails', async () => {
    const { useCase, extractReelMetadata } = setup();
    extractReelMetadata.mockRejectedValue(timeout);

    const result = await useCase.execute(job, 'long transcript', [
      section(0, 'first section text'),
      section(1, 'second section text'),
    ]);

    expect(result.sections).toHaveLength(2);
    expect(result.metadata.tags).toEqual(['creator-tag']);
  });
});
