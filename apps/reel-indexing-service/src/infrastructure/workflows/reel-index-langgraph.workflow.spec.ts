import {
  completionTranscript,
  isSpeechlessAudio,
} from './reel-index-langgraph.workflow';

describe('completionTranscript', () => {
  const audio = { transcriptionAudioManifestKey: 'manifests/r1.json' };
  const segments = [{ id: 0, start: 0, end: 1, text: 'xin chào' }];

  it('clears the transcript when transcribed audio held no speech', () => {
    expect(completionTranscript(audio, undefined, undefined)).toEqual({
      transcript: '',
      transcriptSegments: [],
    });
    expect(completionTranscript(audio, '  ', [])).toEqual({
      transcript: '',
      transcriptSegments: [],
    });
  });

  it('passes speech through unchanged', () => {
    expect(completionTranscript(audio, 'xin chào', segments)).toEqual({
      transcript: 'xin chào',
      transcriptSegments: segments,
    });
  });

  it('leaves a Reel with no audio track as it was', () => {
    expect(completionTranscript({}, undefined, undefined)).toEqual({
      transcript: undefined,
      transcriptSegments: undefined,
    });
  });
});

describe('isSpeechlessAudio', () => {
  const segment = (status: string, transcriptText?: string) =>
    ({ status, transcriptText }) as never;

  it('is true when every segment was transcribed and came back empty', () => {
    expect(
      isSpeechlessAudio([segment('COMPLETED', ''), segment('COMPLETED', '  ')]),
    ).toBe(true);
    expect(isSpeechlessAudio([segment('COMPLETED')])).toBe(true);
  });

  it('is false when any segment holds speech', () => {
    expect(
      isSpeechlessAudio([segment('COMPLETED', ''), segment('COMPLETED', 'hi')]),
    ).toBe(false);
  });

  it('is false when a segment failed or never ran, so a broken transcription still fails', () => {
    expect(
      isSpeechlessAudio([segment('COMPLETED', ''), segment('FAILED')]),
    ).toBe(false);
    expect(isSpeechlessAudio([segment('PENDING')])).toBe(false);
    expect(isSpeechlessAudio([segment('PROCESSING', '')])).toBe(false);
  });

  it('is false with no segments at all', () => {
    expect(isSpeechlessAudio([])).toBe(false);
  });
});
