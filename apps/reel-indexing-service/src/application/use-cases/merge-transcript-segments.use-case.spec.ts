import { MergeTranscriptSegmentsUseCase } from './merge-transcript-segments.use-case';

describe('MergeTranscriptSegmentsUseCase', () => {
  it('clamps provider timestamps to the audio artifact bounds', () => {
    const result = new MergeTranscriptSegmentsUseCase().execute(
      [
        {
          indexAttemptId: 'attempt-1',
          segmentNumber: 0,
          artifactKey: 'audio.wav',
          artifactChecksum: 'checksum',
          startMs: 0,
          endMs: 10_000,
          overlapBeforeMs: 0,
          status: 'COMPLETED',
          attemptCount: 1,
          transcriptText: 'hello',
          transcriptSegments: [{ start: 9, end: 30, text: 'hello', id: 0 }],
        },
      ],
      1,
    );

    expect(result.segments).toEqual([
      expect.objectContaining({ start: 9, end: 10 }),
    ]);
  });

  it('orders overlapping copies that start together by end time, like the section builders', () => {
    const checkpoint = (
      segmentNumber: number,
      startMs: number,
      endMs: number,
      words: Array<[string, number, number]>,
    ) => ({
      indexAttemptId: 'attempt-1',
      segmentNumber,
      artifactKey: `audio-${segmentNumber}.ogg`,
      artifactChecksum: `checksum-${segmentNumber}`,
      startMs,
      endMs,
      overlapBeforeMs: segmentNumber === 0 ? 0 : 2_000,
      status: 'COMPLETED' as const,
      attemptCount: 1,
      transcriptText: words.map(([text]) => text).join(' '),
      transcriptSegments: words.map(([text, start, end], id) => ({
        id,
        start,
        end,
        text,
      })),
    });

    const result = new MergeTranscriptSegmentsUseCase().execute(
      [
        // the first copy hears "wasn't", the second copy of the same audio hears "was"
        checkpoint(0, 0, 10_000, [
          ['what', 8, 9],
          ["wasn't", 9, 9.5],
        ]),
        checkpoint(1, 8_000, 18_000, [
          ['what', 0, 1],
          ['was', 1, 1.2],
        ]),
      ],
      2,
    );

    const order = result.segments?.map((segment) => segment.text);
    expect(order).toEqual(['what', 'what', 'was', "wasn't"]);
    const builderOrder = [...(result.segments ?? [])]
      .sort((left, right) => left.start - right.start || left.end - right.end)
      .map((segment) => segment.text);
    expect(order).toEqual(builderOrder);
    expect(result.mergeAlgorithmVersion).toBe('transcript-merge-v3');
  });
});
