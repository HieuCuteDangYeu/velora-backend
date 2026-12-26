import type { IAiApplicationConfig } from '@ai/domain/interfaces/ai-application-config.interface';
import type { RagChatWorkflowState } from '@ai/domain/interfaces/rag-chat-workflow.interface';
import { CheckContextSufficiencyUseCase } from './check-context-sufficiency.use-case';

describe('CheckContextSufficiencyUseCase', () => {
  const config = {
    get: jest.fn(),
    model: jest.fn(() => 'test/test/sufficiency'),
    timeoutMs: jest.fn(() => 6_000),
    maxCompletionTokens: jest.fn(() => 512),
  } as unknown as IAiApplicationConfig;

  const state = (input: {
    requiredEvidence?: Array<'TRANSCRIPT' | 'VISUAL' | 'AUDIO' | 'METADATA'>;
    evidenceType?: 'TRANSCRIPT' | 'VISUAL' | 'METADATA';
    evidenceText?: string;
  }): RagChatWorkflowState =>
    ({
      userMessage: 'What semantic relation is asserted?',
      route: {
        needsRetrieval: true,
        requiredEvidence: input.requiredEvidence ?? ['TRANSCRIPT'],
      },
      rerankedChunks: input.evidenceText
        ? [
            {
              evidenceType: input.evidenceType ?? 'TRANSCRIPT',
              evidenceText: input.evidenceText,
              chunkText: input.evidenceText,
              tags: [],
            },
          ]
        : [],
    }) as unknown as RagChatWorkflowState;

  it('refuses deterministically when no evidence exists', async () => {
    const service = { generateObject: jest.fn() };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );

    await expect(useCase.execute(state({}))).resolves.toMatchObject({
      sufficient: false,
      missingEvidence: ['TRANSCRIPT'],
      supportedEvidenceIds: [],
      recommendedAction: 'REFUSE_NO_CONTEXT',
      diagnostics: { decisionSource: 'DETERMINISTIC_NO_CONTEXT' },
    });
    expect(service.generateObject).not.toHaveBeenCalled();
  });

  it('refuses when a named Episode does not match the retrieved shared Reel', async () => {
    const service = { generateObject: jest.fn() };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const state = {
      userMessage:
        'Quote the first complete sentence in "The Broken Hero\'s Return Episode 10".',
      route: {
        intent: 'REEL_VIDEO_QUESTION',
        reelQuestionType: 'TRANSCRIPT_CONTENT',
        transcriptRequestKind: 'FIRST_COMPLETE_UTTERANCE',
        needsRetrieval: true,
        requiredEvidence: ['TRANSCRIPT'],
      },
      rerankedChunks: [
        {
          reelId: 'shared-reel',
          title: 'Pet Chat Group Episode 14',
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'She drove all the way down from Jersey.',
          chunkText: 'She drove all the way down from Jersey.',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(state)).resolves.toMatchObject({
      sufficient: false,
      recommendedAction: 'REFUSE_NO_CONTEXT',
      userFacingReason: expect.stringContaining('cannot provide its content'),
      diagnostics: {
        providerStatus: 'NOT_CALLED',
        decisionSource: 'DETERMINISTIC_REEL_TITLE_MISMATCH',
      },
    });
    expect(service.generateObject).not.toHaveBeenCalled();
  });

  it('continues semantic sufficiency when the retrieved title matches', async () => {
    const service = {
      generateObject: jest.fn().mockResolvedValue({
        sufficient: true,
        confidence: 1,
        supportedEvidenceIds: ['e0'],
        reason: 'The requested Reel transcript is available.',
        recommendedAction: 'ANSWER',
      }),
    };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const state = {
      userMessage:
        'Quote the first complete sentence in "The Broken Hero\'s Return Episode 10".',
      route: {
        intent: 'REEL_VIDEO_QUESTION',
        reelQuestionType: 'TRANSCRIPT_CONTENT',
        transcriptRequestKind: 'FIRST_COMPLETE_UTTERANCE',
        needsRetrieval: true,
        requiredEvidence: ['TRANSCRIPT'],
      },
      rerankedChunks: [
        {
          reelId: 'shared-reel',
          title: "The Broken Hero's Return Episode 10",
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'The hero returned home.',
          chunkText: 'The hero returned home.',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(state)).resolves.toMatchObject({
      sufficient: true,
      recommendedAction: 'ANSWER',
    });
    expect(service.generateObject).toHaveBeenCalledTimes(1);
  });

  it('asks for empty text fields on sufficient turns only when switched on', async () => {
    const prompts: string[] = [];
    for (const value of [undefined, 'true']) {
      const service = {
        generateObject: jest.fn().mockResolvedValue({
          sufficient: true,
          confidence: 1,
          supportedEvidenceIds: ['e0'],
          reason: '',
          userFacingReason: '',
          recommendedAction: 'ANSWER',
        }),
      };
      const useCase = new CheckContextSufficiencyUseCase(
        service as never,
        {
          ...config,
          get: jest.fn((key: string) =>
            key === 'AI_RAG_SUFFICIENCY_SHORT_REPLY' ? value : undefined,
          ),
        } as unknown as IAiApplicationConfig,
      );
      await useCase.execute({
        userMessage: 'What does the speaker say about watering?',
        route: {
          intent: 'REEL_VIDEO_QUESTION',
          needsRetrieval: true,
          requiredEvidence: ['TRANSCRIPT'],
        },
        rerankedChunks: [
          {
            chunkId: 'c1',
            reelId: 'r1',
            chunkText: 'Water them every Tuesday.',
            tags: [],
            startTime: 0,
            endTime: 4,
          },
        ],
        accessibleReelIds: ['r1'],
      } as unknown as RagChatWorkflowState);
      prompts.push(
        (service.generateObject.mock.calls[0][0] as { systemPrompt: string })
          .systemPrompt,
      );
    }

    expect(prompts[0]).not.toContain('to empty strings');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe(
      `${prompts[0]}\nWhen sufficient is true, set reason and userFacingReason to empty strings.`,
    );
  });

  it('requires the exact title when containment is switched off', async () => {
    const service = { generateObject: jest.fn() };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      {
        ...config,
        get: jest.fn((key: string) =>
          key === 'AI_RAG_TITLE_CONTAINMENT_ENABLED' ? 'false' : undefined,
        ),
      } as unknown as IAiApplicationConfig,
    );
    const state = {
      userMessage: 'Quote the first complete sentence in "Episode 12".',
      route: { intent: 'REEL_VIDEO_QUESTION', needsRetrieval: true },
      rerankedChunks: [
        {
          reelId: 'shared-reel',
          title: 'Episode 12 | Building Your Professional Brand',
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'The hero returned home.',
          chunkText: 'The hero returned home.',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(state)).resolves.toMatchObject({
      sufficient: false,
      diagnostics: { decisionSource: 'DETERMINISTIC_REEL_TITLE_MISMATCH' },
    });
  });

  describe.each([
    [
      'a partial quote of the stored title',
      '"Episode 12"',
      'Episode 12 | Building Your Professional Brand – BCIS 4385 Podcast',
      true,
    ],
    [
      'the full title inside a library prefix',
      '"Walkthrough Part 33 (Gedo Mark Seal)"',
      '[library] Walkthrough Part 33 (Gedo Mark Seal)',
      true,
    ],
    [
      'punctuation that differs from the stored title',
      '"Part 1 - Kite Vectors"',
      'Part 1: Kite Vectors',
      true,
    ],
    [
      'episode 1 against episode 10',
      '"Alpha Episode 1"',
      'Alpha Episode 10',
      false,
    ],
    [
      'a different episode of the same series',
      '"Alpha Episode 10"',
      'Alpha Episode 14',
      false,
    ],
  ])('named title check: %s', (_name, quoted, stored, matches) => {
    it(matches ? 'continues to semantic sufficiency' : 'refuses', async () => {
      const service = {
        generateObject: jest.fn().mockResolvedValue({
          sufficient: true,
          confidence: 1,
          supportedEvidenceIds: ['e0'],
          reason: 'The requested Reel transcript is available.',
          recommendedAction: 'ANSWER',
        }),
      };
      const useCase = new CheckContextSufficiencyUseCase(
        service as never,
        {
          ...config,
          get: jest.fn((key: string) =>
            key === 'AI_RAG_TITLE_CONTAINMENT_ENABLED' ? 'true' : undefined,
          ),
        } as unknown as IAiApplicationConfig,
      );
      const state = {
        userMessage: `Quote the first complete sentence in ${quoted}.`,
        route: {
          intent: 'REEL_VIDEO_QUESTION',
          reelQuestionType: 'TRANSCRIPT_CONTENT',
          transcriptRequestKind: 'FIRST_COMPLETE_UTTERANCE',
          needsRetrieval: true,
          requiredEvidence: ['TRANSCRIPT'],
        },
        rerankedChunks: [
          {
            reelId: 'shared-reel',
            title: stored,
            evidenceType: 'TRANSCRIPT',
            evidenceText: 'The hero returned home.',
            chunkText: 'The hero returned home.',
            tags: [],
          },
        ],
      } as unknown as RagChatWorkflowState;

      const result = await useCase.execute(state);
      if (matches) {
        expect(result.diagnostics?.decisionSource).not.toBe(
          'DETERMINISTIC_REEL_TITLE_MISMATCH',
        );
        expect(service.generateObject).toHaveBeenCalledTimes(1);
      } else {
        expect(result).toMatchObject({
          sufficient: false,
          diagnostics: {
            decisionSource: 'DETERMINISTIC_REEL_TITLE_MISMATCH',
          },
        });
        expect(service.generateObject).not.toHaveBeenCalled();
      }
    });
  });

  it('uses the exact indexed transcript range instead of an earlier overlapping chunk', async () => {
    const service = { generateObject: jest.fn() };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const state = {
      userMessage:
        'Quote the first complete sentence in the indexed transcript segment spanning 23.86–68.76 seconds of "Episode Five".',
      route: {
        intent: 'REEL_VIDEO_QUESTION',
        reelQuestionType: 'TRANSCRIPT_CONTENT',
        transcriptRequestKind: 'FIRST_COMPLETE_UTTERANCE',
        needsRetrieval: true,
        requiredEvidence: ['TRANSCRIPT'],
      },
      retrievalPlan: {
        sourceOrder: 'ASC',
        sourceTimestampSec: 23.86,
        sourceTimestampEndSec: 68.76,
        transcriptTimestampSec: 23.86,
        transcriptTimestampEndSec: 68.76,
        requiresReelCoverage: false,
        mode: 'REEL_HYBRID',
        query: 'first complete sentence',
        searchLimit: 2,
        rerankLimit: 2,
        shouldRerank: false,
        reason: 'Read the requested transcript window.',
      },
      retrievedChunks: [
        { chunkId: 'overlap', reelId: 'reel-1' },
        { chunkId: 'exact-range', reelId: 'reel-1' },
      ],
      rerankedChunks: [
        {
          chunkId: 'overlap',
          reelId: 'reel-1',
          title: 'Episode Five',
          evidenceType: 'TRANSCRIPT',
          startTime: 0,
          endTime: 44.88,
          evidenceText: 'The earlier overlapping transcript sentence.',
          chunkText: 'The earlier overlapping transcript sentence.',
          tags: [],
        },
        {
          chunkId: 'exact-range',
          reelId: 'reel-1',
          title: 'Episode Five',
          evidenceType: 'TRANSCRIPT',
          startTime: 23.86,
          endTime: 68.76,
          evidenceText: 'Miss me? The dialogue continues after that.',
          chunkText: 'Miss me? The dialogue continues after that.',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(state)).resolves.toMatchObject({
      sufficient: true,
      supportedEvidenceIds: ['e1'],
      recommendedAction: 'ANSWER',
      diagnostics: {
        providerStatus: 'NOT_CALLED',
        decisionSource: 'DETERMINISTIC_TRANSCRIPT_RANGE',
      },
    });
    expect(service.generateObject).not.toHaveBeenCalled();
  });

  describe('a question the shared video does not cover (evidence distance guard)', () => {
    const modelAnswer = {
      sufficient: true,
      confidence: 0.9,
      availableEvidence: ['TRANSCRIPT'],
      missingEvidence: [],
      supportedEvidenceIds: ['e0'],
      reason: 'ok',
      recommendedAction: 'ANSWER',
    };
    const run = async (
      distances: Array<number | null>,
      flags: Record<string, string> = {},
      overrides: Record<string, unknown> = {},
      answerCheck?: unknown,
    ) => {
      const service = {
        generateObject: jest.fn().mockResolvedValue(modelAnswer),
      };
      const guardConfig = {
        ...config,
        get: jest.fn((key: string) => flags[key]),
      } as unknown as IAiApplicationConfig;
      const useCase = new CheckContextSufficiencyUseCase(
        service as never,
        guardConfig,
        answerCheck as never,
      );
      const chunks = distances.map((distance, i) => ({
        chunkId: `c${i}`,
        reelId: 'reel-1',
        evidenceType: 'TRANSCRIPT',
        startTime: i * 10,
        endTime: i * 10 + 8,
        distance,
        evidenceText: `Excerpt ${i} of the transcript.`,
        chunkText: `Excerpt ${i} of the transcript.`,
        tags: [],
      }));
      const state = {
        userMessage: 'In this video, what does the speaker say about licences?',
        route: {
          intent: 'REEL_VIDEO_QUESTION',
          reelQuestionType: 'TRANSCRIPT_CONTENT',
          transcriptRequestKind: 'NONE',
          needsRetrieval: true,
          requiredEvidence: ['TRANSCRIPT'],
          ...((overrides.route as object) ?? {}),
        },
        retrievalPlan: {
          requiresReelCoverage: false,
          ...((overrides.plan as object) ?? {}),
        },
        retrievedChunks: chunks,
        rerankedChunks: chunks,
      } as unknown as RagChatWorkflowState;
      return { service, result: await useCase.execute(state) };
    };

    it('refuses without a model call when even the closest excerpt is far from the question', async () => {
      const { service, result } = await run([0.62, 0.7, 0.58]);
      expect(result).toMatchObject({
        sufficient: false,
        recommendedAction: 'REFUSE_NO_CONTEXT',
        userFacingReason: expect.stringContaining('could not find'),
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_EVIDENCE_DISTANCE',
        },
      });
      expect(service.generateObject).not.toHaveBeenCalled();
    });

    it('leaves the model in charge when any excerpt is close to the question', async () => {
      const { service } = await run([0.62, 0.41]);
      expect(service.generateObject).toHaveBeenCalled();
    });

    it('is on by default and can be switched off', async () => {
      const off = await run([0.7, 0.8], {
        AI_CONTEXT_EVIDENCE_DISTANCE_GUARD: 'false',
      });
      expect(off.service.generateObject).toHaveBeenCalled();
      const on = await run([0.7, 0.8]);
      expect(on.service.generateObject).not.toHaveBeenCalled();
    });

    it('honours a configured limit', async () => {
      const { service } = await run([0.62], {
        AI_CONTEXT_MAX_EVIDENCE_DISTANCE: '0.7',
      });
      expect(service.generateObject).toHaveBeenCalled();
    });

    describe('just past the limit, with the remote answer check', () => {
      const check = (answered: boolean | undefined, band = 0.6) => ({
        rescueMaxDistance: jest.fn(() => band),
        answersQuestion: jest.fn().mockResolvedValue(answered),
      });

      it('lifts the refusal only when the excerpts answer the question', async () => {
        const yes = check(true);
        const answered = await run([0.566, 0.62], {}, {}, yes);
        expect(answered.service.generateObject).toHaveBeenCalled();
        expect(yes.answersQuestion).toHaveBeenCalledWith(
          'In this video, what does the speaker say about licences?',
          ['Excerpt 0 of the transcript.', 'Excerpt 1 of the transcript.'],
        );
        for (const verdict of [false, undefined]) {
          const kept = await run([0.566], {}, {}, check(verdict));
          expect(kept.result.diagnostics?.decisionSource).toBe(
            'DETERMINISTIC_EVIDENCE_DISTANCE',
          );
        }
      });

      it('does not ask beyond the band, or when the check is off', async () => {
        const far = check(true);
        const beyond = await run([0.61], {}, {}, far);
        expect(beyond.result.diagnostics?.decisionSource).toBe(
          'DETERMINISTIC_EVIDENCE_DISTANCE',
        );
        expect(far.answersQuestion).not.toHaveBeenCalled();
        const off = {
          rescueMaxDistance: jest.fn(() => undefined),
          answersQuestion: jest.fn(),
        };
        const offResult = await run([0.566], {}, {}, off);
        expect(offResult.result.diagnostics?.decisionSource).toBe(
          'DETERMINISTIC_EVIDENCE_DISTANCE',
        );
        expect(off.answersQuestion).not.toHaveBeenCalled();
      });
    });

    it('fails open when an excerpt has no distance (a chronological read)', async () => {
      const { service } = await run([0.7, null]);
      expect(service.generateObject).toHaveBeenCalled();
    });

    describe('with the reranker as a second signal', () => {
      const flags = { AI_CONTEXT_EVIDENCE_RERANK_GUARD: 'true' };
      const withScores = async (
        distances: number[],
        scores: Array<number | undefined>,
        values: Record<string, string> = flags,
      ) => {
        const service = {
          generateObject: jest.fn().mockResolvedValue(modelAnswer),
        };
        const useCase = new CheckContextSufficiencyUseCase(
          service as never,
          {
            ...config,
            get: jest.fn((key: string) => values[key]),
          } as unknown as IAiApplicationConfig,
        );
        const chunks = distances.map((distance, i) => ({
          chunkId: `c${i}`,
          reelId: 'reel-1',
          evidenceType: 'TRANSCRIPT',
          startTime: i * 10,
          endTime: i * 10 + 8,
          distance,
          rerankScore: scores[i],
          evidenceText: `Excerpt ${i}.`,
          chunkText: `Excerpt ${i}.`,
          tags: [],
        }));
        const state = {
          userMessage: 'In this video, why does the dashboard ask for files?',
          route: {
            intent: 'REEL_VIDEO_QUESTION',
            reelQuestionType: 'TRANSCRIPT_CONTENT',
            transcriptRequestKind: 'NONE',
            needsRetrieval: true,
            requiredEvidence: ['TRANSCRIPT'],
          },
          retrievalPlan: { requiresReelCoverage: false },
          retrievedChunks: chunks,
          rerankedChunks: chunks,
        } as unknown as RagChatWorkflowState;
        return { service, result: await useCase.execute(state) };
      };

      it('refuses a moderately far excerpt that the reranker also finds irrelevant', async () => {
        const { service, result } = await withScores([0.5, 0.52], [0.002, 0.0]);
        expect(result.diagnostics?.decisionSource).toBe(
          'DETERMINISTIC_EVIDENCE_DISTANCE',
        );
        expect(service.generateObject).not.toHaveBeenCalled();
      });

      it.each([
        ['the reranker finds one excerpt relevant', [0.5, 0.52], [0.002, 0.4]],
        [
          'the closest excerpt is within the soft limit',
          [0.45, 0.52],
          [0.0, 0.0],
        ],
        ['no excerpt has a rerank score', [0.5, 0.52], [undefined, undefined]],
      ] as const)(
        'leaves the model in charge when %s',
        async (_name, distances, scores) => {
          const { service } = await withScores([...distances], [...scores]);
          expect(service.generateObject).toHaveBeenCalled();
        },
      );

      it('lets the scored excerpts decide when others carry no score', async () => {
        const { service, result } = await withScores(
          [0.5, 0.52, 0.53],
          [0.0001, 0.0002, undefined],
        );
        expect(result.diagnostics?.decisionSource).toBe(
          'DETERMINISTIC_EVIDENCE_DISTANCE',
        );
        expect(service.generateObject).not.toHaveBeenCalled();
      });

      it('does nothing unless switched on', async () => {
        const { service } = await withScores([0.5, 0.52], [0.0, 0.0], {});
        expect(service.generateObject).toHaveBeenCalled();
      });
    });

    it.each([
      ['a named time window', { plan: { transcriptTimestampSec: 100 } }],
      ['chronological order', { plan: { sourceOrder: 'ASC' } }],
      ['a multi-reel comparison', { plan: { requiresReelCoverage: true } }],
      [
        'a visual question',
        {
          route: {
            reelQuestionType: 'VISUAL_CONTENT',
            requiredEvidence: ['VISUAL'],
          },
        },
      ],
      [
        'a first-sentence request',
        { route: { transcriptRequestKind: 'FIRST_COMPLETE_UTTERANCE' } },
      ],
    ] as const)('does not judge %s by distance', async (_name, overrides) => {
      const { result } = await run([0.7, 0.8], {}, overrides);
      expect(result.diagnostics?.decisionSource).not.toBe(
        'DETERMINISTIC_EVIDENCE_DISTANCE',
      );
    });
  });

  describe('a summary of a named time range', () => {
    const run = async (
      chunks: Array<[number, number]>,
      plan: Record<string, unknown> = {
        transcriptTimestampSec: 131,
        transcriptTimestampEndSec: 202,
      },
      kind: 'NONE' | 'FIRST_COMPLETE_UTTERANCE' = 'NONE',
    ) => {
      const service = { generateObject: jest.fn() };
      const useCase = new CheckContextSufficiencyUseCase(
        service as never,
        config,
      );
      const state = {
        userMessage: 'Summarize what is said from 2:11 to 3:22.',
        route: {
          intent: 'REEL_VIDEO_QUESTION',
          reelQuestionType: 'TRANSCRIPT_CONTENT',
          transcriptRequestKind: kind,
          needsRetrieval: true,
          requiredEvidence: ['TRANSCRIPT'],
        },
        retrievalPlan: {
          sourceOrder: 'ASC',
          requiresReelCoverage: false,
          ...plan,
        },
        retrievedChunks: chunks.map((_, i) => ({
          chunkId: `c${i}`,
          reelId: 'reel-1',
        })),
        rerankedChunks: chunks.map(([startTime, endTime], i) => ({
          chunkId: `c${i}`,
          reelId: 'reel-1',
          evidenceType: 'TRANSCRIPT',
          startTime,
          endTime,
          evidenceText: `Excerpt ${i}: ${'spoken words '.repeat(Math.ceil((endTime - startTime) * 1.2))}`,
          chunkText: `Excerpt ${i}: ${'spoken words '.repeat(Math.ceil((endTime - startTime) * 1.2))}`,
          tags: [],
        })),
      } as unknown as RagChatWorkflowState;
      return { service, result: await useCase.execute(state) };
    };

    it('is sufficient without a model call and supports every excerpt that overlaps the interval', async () => {
      const { service, result } = await run([
        [100, 125],
        [125, 160],
        [160, 205],
        [300, 330],
      ]);
      expect(result).toMatchObject({
        sufficient: true,
        supportedEvidenceIds: ['e1', 'e2'],
        recommendedAction: 'ANSWER',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_TRANSCRIPT_RANGE',
        },
      });
      expect(service.generateObject).not.toHaveBeenCalled();
    });

    it('asks the model when the overlapping excerpts hold too little text for the interval', async () => {
      const { service, result } = await run(
        [[131, 202]]
          .map(([a, b]) => [a, b] as [number, number])
          .map(([a]) => [a, a + 1] as [number, number]),
      );
      expect(result.sufficient).toBe(false);
      expect(service.generateObject).toHaveBeenCalled();
    });

    it('asks the model when nothing overlaps the interval or the request is a first-line one', async () => {
      for (const [chunks, kind] of [
        [[[300, 330]], 'NONE'],
        [[[160, 205]], 'FIRST_COMPLETE_UTTERANCE'],
      ] as const) {
        const service = { generateObject: jest.fn() };
        service.generateObject.mockResolvedValue({
          sufficient: false,
          confidence: 0.2,
          availableEvidence: [],
          missingEvidence: ['TRANSCRIPT'],
          supportedEvidenceIds: [],
          reason: 'x',
          recommendedAction: 'REFUSE_NO_CONTEXT',
        });
        const useCase = new CheckContextSufficiencyUseCase(
          service as never,
          config,
        );
        const state = {
          userMessage: 'Summarize what is said from 2:11 to 3:22.',
          route: {
            intent: 'REEL_VIDEO_QUESTION',
            reelQuestionType: 'TRANSCRIPT_CONTENT',
            transcriptRequestKind: kind,
            needsRetrieval: true,
            requiredEvidence: ['TRANSCRIPT'],
          },
          retrievalPlan: {
            sourceOrder: 'ASC',
            requiresReelCoverage: false,
            transcriptTimestampSec: 131,
            transcriptTimestampEndSec: 202,
          },
          retrievedChunks: [],
          rerankedChunks: chunks.map(([startTime, endTime], i) => ({
            chunkId: `c${i}`,
            reelId: 'reel-1',
            evidenceType: 'TRANSCRIPT',
            startTime,
            endTime,
            evidenceText: 'x',
            chunkText: 'x',
            tags: [],
          })),
        } as unknown as RagChatWorkflowState;
        await useCase.execute(state).catch(() => undefined);
        expect(service.generateObject).toHaveBeenCalled();
      }
    });
  });

  describe('a question about one named second', () => {
    const build = (
      plan: Record<string, unknown>,
      chunks: Array<[number, number]>,
      kind: 'NONE' | 'FIRST_COMPLETE_UTTERANCE' = 'NONE',
    ) => {
      const service = { generateObject: jest.fn() };
      const useCase = new CheckContextSufficiencyUseCase(
        service as never,
        config,
      );
      const state = {
        userMessage: 'What does the speaker say at 3:33?',
        route: {
          intent: 'REEL_VIDEO_QUESTION',
          reelQuestionType: 'TRANSCRIPT_CONTENT',
          transcriptRequestKind: kind,
          needsRetrieval: true,
          requiredEvidence: ['TRANSCRIPT'],
        },
        retrievalPlan: {
          sourceOrder: 'ASC',
          requiresReelCoverage: false,
          ...plan,
        },
        retrievedChunks: chunks.map((_, i) => ({
          chunkId: `c${i}`,
          reelId: 'reel-1',
        })),
        rerankedChunks: chunks.map(([startTime, endTime], i) => ({
          chunkId: `c${i}`,
          reelId: 'reel-1',
          evidenceType: 'TRANSCRIPT',
          startTime,
          endTime,
          evidenceText: `Excerpt ${i} of the transcript.`,
          chunkText: `Excerpt ${i} of the transcript.`,
          tags: [],
        })),
      } as unknown as RagChatWorkflowState;
      return { service, useCase, state };
    };

    it('is sufficient without a model call when an excerpt spans the second', async () => {
      const { service, useCase, state } = build(
        { transcriptTimestampSec: 213 },
        [
          [0, 40],
          [190, 240],
        ],
      );
      await expect(useCase.execute(state)).resolves.toMatchObject({
        sufficient: true,
        supportedEvidenceIds: ['e1'],
        recommendedAction: 'ANSWER',
        diagnostics: {
          providerStatus: 'NOT_CALLED',
          decisionSource: 'DETERMINISTIC_TRANSCRIPT_POINT',
        },
      });
      expect(service.generateObject).not.toHaveBeenCalled();
    });

    it('leaves the model in charge when no excerpt spans the second, and for first-line requests', async () => {
      for (const [plan, chunks, kind] of [
        [{ transcriptTimestampSec: 213 }, [[0, 40]], 'NONE'],
        [
          { transcriptTimestampSec: 213 },
          [[190, 240]],
          'FIRST_COMPLETE_UTTERANCE',
        ],
      ] as const) {
        const { service, useCase, state } = build(
          { ...plan },
          chunks.map(([a, b]) => [a, b] as [number, number]),
          kind,
        );
        service.generateObject.mockResolvedValue({
          sufficient: false,
          confidence: 0.2,
          availableEvidence: [],
          missingEvidence: ['TRANSCRIPT'],
          supportedEvidenceIds: [],
          reason: 'x',
          recommendedAction: 'REFUSE_NO_CONTEXT',
        });
        await useCase.execute(state).catch(() => undefined);
        expect(service.generateObject).toHaveBeenCalled();
      }
    });
  });

  it('refuses a comparison when reranking drops one retrieved Reel', async () => {
    const service = { generateObject: jest.fn() };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const comparisonState = {
      userMessage: 'Compare both shared Reels.',
      route: {
        intent: 'REEL_VIDEO_QUESTION',
        reelQuestionType: 'TRANSCRIPT_CONTENT',
        needsRetrieval: true,
        requiredEvidence: ['TRANSCRIPT'],
      },
      retrievalPlan: { requiresReelCoverage: true },
      retrievedChunks: [
        { reelId: 'reel-1', evidenceType: 'TRANSCRIPT', chunkText: 'one' },
        { reelId: 'reel-2', evidenceType: 'TRANSCRIPT', chunkText: 'two' },
      ],
      rerankedChunks: [
        {
          reelId: 'reel-1',
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'one',
          chunkText: 'one',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(comparisonState)).resolves.toMatchObject({
      sufficient: false,
      missingReelIds: ['reel-2'],
      recommendedAction: 'REFUSE_NO_CONTEXT',
    });
    expect(service.generateObject).not.toHaveBeenCalled();
  });

  it('refuses a multi-Reel multimodal answer when one Reel lacks a required modality', async () => {
    const service = { generateObject: jest.fn() };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const state = {
      userMessage: 'Compare what is visible and said in both shared Reels.',
      route: {
        intent: 'REEL_VIDEO_QUESTION',
        reelQuestionType: 'MULTIMODAL_CONTENT',
        needsRetrieval: true,
        requiredEvidence: ['TRANSCRIPT', 'VISUAL'],
      },
      retrievalPlan: { requiresReelCoverage: true },
      retrievedChunks: [
        { reelId: 'reel-1', evidenceType: 'TRANSCRIPT', chunkText: 'speech 1' },
        { reelId: 'reel-1', evidenceType: 'VISUAL', chunkText: 'scene 1' },
        { reelId: 'reel-2', evidenceType: 'TRANSCRIPT', chunkText: 'speech 2' },
        { reelId: 'reel-2', evidenceType: 'VISUAL', chunkText: 'scene 2' },
      ],
      rerankedChunks: [
        {
          reelId: 'reel-1',
          evidenceType: 'TRANSCRIPT',
          chunkText: 'speech 1',
          tags: [],
        },
        {
          reelId: 'reel-1',
          evidenceType: 'VISUAL',
          chunkText: 'scene 1',
          tags: [],
        },
        {
          reelId: 'reel-2',
          evidenceType: 'TRANSCRIPT',
          chunkText: 'speech 2',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(state)).resolves.toMatchObject({
      sufficient: false,
      missingReelIds: ['reel-2'],
      recommendedAction: 'REFUSE_NO_CONTEXT',
    });
    expect(service.generateObject).not.toHaveBeenCalled();
  });

  it('requires both transcript and visual evidence for a multimodal route', async () => {
    const service = {
      generateObject: jest.fn().mockResolvedValue({
        sufficient: true,
        confidence: 1,
        supportedEvidenceIds: ['e0', 'e1'],
        reason: 'Both modalities directly support the request.',
        recommendedAction: 'ANSWER',
      }),
    };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const multimodalState = {
      userMessage:
        'What did the speaker say while the blue device was visible?',
      route: {
        intent: 'REEL_VIDEO_QUESTION',
        reelQuestionType: 'MULTIMODAL_CONTENT',
        needsRetrieval: true,
        requiredEvidence: ['TRANSCRIPT', 'VISUAL'],
      },
      rerankedChunks: [
        {
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'The device is ready.',
          chunkText: 'The device is ready.',
          tags: [],
        },
        {
          evidenceType: 'VISUAL',
          evidenceText: 'A blue device is visible.',
          chunkText: 'A blue device is visible.',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;
    await expect(useCase.execute(multimodalState)).resolves.toMatchObject({
      sufficient: true,
      availableEvidence: ['TRANSCRIPT', 'VISUAL'],
    });
  });

  it('deterministically accepts timestamp-matched evidence for a single-Reel multimodal range', async () => {
    const service = { generateObject: jest.fn() };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const multimodalState = {
      userMessage:
        'For "Pet Chat Group Episode 11", describe the sampled frame at 105.04 seconds and summarize the indexed speech segment at 61.3–106.19362 seconds. Keep what is visible separate from what is said.',
      route: {
        intent: 'REEL_VIDEO_QUESTION',
        reelQuestionType: 'MULTIMODAL_CONTENT',
        needsRetrieval: true,
        requiredEvidence: ['TRANSCRIPT', 'VISUAL'],
      },
      retrievalPlan: {
        mode: 'REEL_HYBRID',
        sourceOrder: 'ASC',
        sourceTimestampSec: undefined,
        sourceTimestampEndSec: undefined,
        transcriptTimestampSec: 61.3,
        transcriptTimestampEndSec: 106.19362,
        visualTimestampSec: 105.04,
        requiresReelCoverage: false,
      },
      rerankedChunks: [
        {
          chunkId: 'speech-segment',
          reelId: 'reel-1',
          title: 'Pet Chat Group Episode 11',
          evidenceType: 'TRANSCRIPT',
          startTime: 61.3,
          endTime: 106.19362,
          evidenceText: 'The speaker greets the cat and offers a home.',
          chunkText: 'The speaker greets the cat and offers a home.',
          tags: [],
        },
        {
          chunkId: 'visual-frame',
          reelId: 'reel-1',
          title: 'Pet Chat Group Episode 11',
          evidenceType: 'VISUAL',
          startTime: 105.04,
          endTime: 105.04,
          evidenceText: 'A woman sits on a couch in a living room.',
          chunkText: 'A woman sits on a couch in a living room.',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(multimodalState)).resolves.toMatchObject({
      sufficient: true,
      availableEvidence: ['TRANSCRIPT', 'VISUAL', 'METADATA'],
      missingEvidence: [],
      supportedEvidenceIds: ['e0', 'e1'],
      recommendedAction: 'ANSWER',
      diagnostics: {
        providerStatus: 'NOT_CALLED',
        decisionSource: 'DETERMINISTIC_MULTIMODAL_RANGE',
      },
    });
    expect(service.generateObject).not.toHaveBeenCalled();
  });

  it('instructs the judge to assess requested Reel comparisons independently', async () => {
    const service = {
      generateObject: jest.fn().mockResolvedValue({
        sufficient: true,
        confidence: 1,
        supportedEvidenceIds: ['e0', 'e1'],
        reason: 'Each requested Reel has a relevant transcript segment.',
        recommendedAction: 'ANSWER',
      }),
    };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const segmentTail = 'The final transcript clause remains available.';
    const longFirstSegment = `${'The opening transcript describes the setting. '.repeat(15)}${segmentTail}`;
    const comparisonState = {
      userMessage: 'Compare the first transcript segment from both Reels.',
      route: {
        intent: 'REEL_VIDEO_QUESTION',
        reelQuestionType: 'TRANSCRIPT_CONTENT',
        needsRetrieval: true,
        requiredEvidence: ['TRANSCRIPT'],
      },
      retrievalPlan: {
        sourceOrder: 'ASC',
        searchLimit: 1,
        requiresReelCoverage: true,
      },
      retrievedChunks: [
        { reelId: 'reel-1', evidenceType: 'TRANSCRIPT', chunkText: 'one' },
        { reelId: 'reel-2', evidenceType: 'TRANSCRIPT', chunkText: 'two' },
      ],
      rerankedChunks: [
        {
          reelId: 'reel-1',
          evidenceType: 'TRANSCRIPT',
          evidenceText: longFirstSegment,
          chunkText: longFirstSegment,
          tags: [],
        },
        {
          reelId: 'reel-2',
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'The second clip opens with a police report.',
          chunkText: 'The second clip opens with a police report.',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(comparisonState)).resolves.toMatchObject({
      sufficient: true,
      supportedEvidenceIds: ['e0', 'e1'],
    });
    expect(service.generateObject.mock.calls[0][0].systemPrompt).toMatch(
      /assess each requested Reel independently/i,
    );
    expect(service.generateObject.mock.calls[0][0].systemPrompt).toMatch(
      /earliest source-ordered transcript item for each Reel/i,
    );
    expect(service.generateObject.mock.calls[0][0].systemPrompt).toContain(
      'A comparison does not require a prewritten comparative conclusion in the retrieved evidence.',
    );
    expect(service.generateObject.mock.calls[0][0].userPrompt).toContain(
      '"requiresReelCoverage":true',
    );
    expect(service.generateObject.mock.calls[0][0].userPrompt).toContain(
      '"sourceOrder":"ASC"',
    );
    expect(service.generateObject.mock.calls[0][0].userPrompt).toContain(
      '"searchLimit":1',
    );
    expect(service.generateObject.mock.calls[0][0].userPrompt).toContain(
      segmentTail,
    );
  });

  it('requires textual coverage across a timed summary interval', async () => {
    const service = {
      generateObject: jest.fn().mockResolvedValue({
        sufficient: false,
        confidence: 0.9,
        supportedEvidenceIds: [],
        missingEvidence: ['TRANSCRIPT'],
        reason: 'A short excerpt does not cover the requested interval.',
        userFacingReason: 'I found only a small part of that interval.',
        recommendedAction: 'REFUSE_NO_CONTEXT',
      }),
    };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const state = {
      userMessage:
        'Summarize what is said in the indexed transcript segment spanning 8–63.9 seconds.',
      route: {
        intent: 'REEL_VIDEO_QUESTION',
        reelQuestionType: 'TRANSCRIPT_CONTENT',
        transcriptRequestKind: 'NONE',
        needsRetrieval: true,
        requiredEvidence: ['TRANSCRIPT'],
      },
      retrievalPlan: {
        mode: 'REEL_HYBRID',
        sourceOrder: 'ASC',
        sourceTimestampSec: 8,
        sourceTimestampEndSec: 63.9,
        transcriptTimestampSec: 8,
        transcriptTimestampEndSec: 63.9,
        requiresReelCoverage: false,
        searchLimit: 4,
        rerankLimit: 4,
        shouldRerank: false,
      },
      rerankedChunks: [
        {
          chunkId: 'short-excerpt',
          reelId: 'reel-1',
          evidenceType: 'TRANSCRIPT',
          evidenceText:
            "Absolutely, he won't be able to resist. He's addicted to",
          chunkText: "Absolutely, he won't be able to resist. He's addicted to",
          startTime: 8,
          endTime: 63.9,
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(state)).resolves.toMatchObject({
      sufficient: false,
      recommendedAction: 'REFUSE_NO_CONTEXT',
    });
    expect(service.generateObject.mock.calls[0][0].systemPrompt).toContain(
      'Exact or overlapping timestamps do not prove that a short chunk contains every material statement.',
    );
  });

  it('accepts direct source-ordered evidence when the judge falsely refuses a named comparison', async () => {
    const service = {
      generateObject: jest.fn().mockResolvedValue({
        sufficient: false,
        confidence: 1,
        supportedEvidenceIds: [],
        reason: 'The excerpts do not contain a prewritten comparison.',
        userFacingReason: 'Could not find direct statement attribution.',
        recommendedAction: 'REFUSE_NO_CONTEXT',
      }),
    };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const comparisonState = {
      userMessage:
        'Compare the first indexed transcript segments of "Alpha Episode 10" and "Alpha Episode 1". Attribute each statement to its own clip.',
      route: {
        intent: 'REEL_VIDEO_QUESTION',
        reelQuestionType: 'TRANSCRIPT_CONTENT',
        needsRetrieval: true,
        requiredEvidence: ['TRANSCRIPT'],
      },
      retrievalPlan: {
        sourceOrder: 'ASC',
        requiresReelCoverage: true,
      },
      retrievedChunks: [
        {
          reelId: 'reel-10',
          title: 'Alpha Episode 10',
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'The first clip opens with Darius returning.',
          chunkText: 'The first clip opens with Darius returning.',
        },
        {
          reelId: 'reel-1',
          title: 'Alpha Episode 1',
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'The second clip opens with Miranda arriving.',
          chunkText: 'The second clip opens with Miranda arriving.',
        },
      ],
      rerankedChunks: [
        {
          reelId: 'reel-10',
          title: 'Alpha Episode 10',
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'The first clip opens with Darius returning.',
          chunkText: 'The first clip opens with Darius returning.',
          tags: [],
        },
        {
          reelId: 'reel-1',
          title: 'Alpha Episode 1',
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'The second clip opens with Miranda arriving.',
          chunkText: 'The second clip opens with Miranda arriving.',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(comparisonState)).resolves.toMatchObject({
      sufficient: true,
      confidence: 1,
      supportedEvidenceIds: ['e0', 'e1'],
      recommendedAction: 'ANSWER',
      reason:
        'Source-ordered transcript evidence directly covers each explicitly requested Reel.',
      diagnostics: {
        providerStatus: 'SUCCESS',
        decisionSource: 'DETERMINISTIC_COMPLETE_REEL_COVERAGE',
      },
    });

    const missingTextState = {
      ...comparisonState,
      rerankedChunks: [
        comparisonState.rerankedChunks[0],
        {
          ...comparisonState.rerankedChunks[1],
          evidenceText: '',
          chunkText: '',
        },
      ],
    };
    await expect(useCase.execute(missingTextState)).resolves.toMatchObject({
      sufficient: false,
      recommendedAction: 'REFUSE_NO_CONTEXT',
    });
  });

  it('refuses a required user-memory request when the memory tool is empty', async () => {
    const service = { generateObject: jest.fn() };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const memoryState = {
      userMessage: 'What database do I prefer?',
      route: {
        intent: 'USER_MEMORY_QUESTION',
        needsRetrieval: false,
        requiredEvidence: ['USER_MEMORY'],
        toolPlan: {
          allowedTools: ['search_user_memory'],
          requiredTools: ['search_user_memory'],
        },
      },
      userMemories: { memories: [] },
      contextToolExecution: {
        allowedTools: ['search_user_memory'],
        requiredTools: ['search_user_memory'],
        stepCount: 1,
        calls: [
          {
            toolName: 'search_user_memory',
            status: 'EMPTY',
            itemCount: 0,
            latencyMs: 2,
          },
        ],
        providerStatus: 'SUCCESS',
      },
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(memoryState)).resolves.toMatchObject({
      sufficient: false,
      recommendedAction: 'REFUSE_NO_CONTEXT',
      diagnostics: { decisionSource: 'DETERMINISTIC_REQUIRED_TOOL' },
    });
    expect(service.generateObject).not.toHaveBeenCalled();
  });

  it('accepts usable user memory without a second semantic sufficiency call', async () => {
    const service = { generateObject: jest.fn() };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const memoryState = {
      userMessage: 'What database do I prefer?',
      route: {
        intent: 'USER_MEMORY_QUESTION',
        needsRetrieval: false,
        requiredEvidence: ['USER_MEMORY'],
        toolPlan: {
          allowedTools: ['search_user_memory'],
          requiredTools: ['search_user_memory'],
        },
      },
      userMemories: {
        memories: [
          {
            userId: 'user-1',
            type: 'PREFERENCE',
            content: 'PostgreSQL',
            confidence: 0.9,
          },
        ],
      },
      contextToolExecution: {
        allowedTools: ['search_user_memory'],
        requiredTools: ['search_user_memory'],
        stepCount: 1,
        calls: [
          {
            toolName: 'search_user_memory',
            status: 'SUCCESS',
            itemCount: 1,
            latencyMs: 2,
          },
        ],
        providerStatus: 'SUCCESS',
      },
    } as unknown as RagChatWorkflowState;

    await expect(useCase.execute(memoryState)).resolves.toMatchObject({
      sufficient: true,
      availableEvidence: ['USER_MEMORY'],
      diagnostics: { decisionSource: 'DETERMINISTIC_REQUIRED_TOOL' },
    });
    expect(service.generateObject).not.toHaveBeenCalled();
  });

  it('refuses deterministically when the required modality is absent', async () => {
    const service = { generateObject: jest.fn() };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );

    await expect(
      useCase.execute(
        state({
          requiredEvidence: ['VISUAL'],
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'A speaker discusses a glyph.',
        }),
      ),
    ).resolves.toMatchObject({
      sufficient: false,
      missingEvidence: ['VISUAL'],
      supportedEvidenceIds: [],
      diagnostics: { decisionSource: 'DETERMINISTIC_REQUIRED_MODALITY' },
    });
    expect(service.generateObject).not.toHaveBeenCalled();
  });

  it.each([
    ['supports an unseen relation', true, 'ANSWER'],
    ['contains only a nearby topic', false, 'REFUSE_NO_CONTEXT'],
  ])(
    'uses the semantic decision when evidence %s',
    async (_description, sufficient, recommendedAction) => {
      const service = {
        generateObject: jest.fn().mockResolvedValue({
          sufficient,
          confidence: 0.87,
          availableEvidence: ['TRANSCRIPT'],
          missingEvidence: sufficient ? [] : ['TRANSCRIPT'],
          supportedEvidenceIds: sufficient ? ['e0'] : [],
          reason: 'Semantic evidence judgment.',
          userFacingReason: sufficient ? '' : 'The relation is unsupported.',
          recommendedAction,
        }),
      };
      const useCase = new CheckContextSufficiencyUseCase(
        service as never,
        config,
      );

      await expect(
        useCase.execute(
          state({ evidenceText: 'A novel relation appears in this passage.' }),
        ),
      ).resolves.toMatchObject({
        sufficient,
        missingEvidence: [],
        supportedEvidenceIds: sufficient ? ['e0'] : [],
        diagnostics: { providerStatus: 'SUCCESS', decisionSource: 'LLM' },
      });
      expect(service.generateObject).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'test/test/sufficiency',
          timeoutMs: 6_000,
          temperature: 0,
          schemaVersion: 'context-sufficiency-v2',
        }),
      );
      const schema = service.generateObject.mock.calls[0][0].jsonSchema;
      expect(schema.required).not.toEqual(
        expect.arrayContaining(['availableEvidence', 'missingEvidence']),
      );
      expect(schema.properties).toMatchObject({
        confidence: { minimum: 0, maximum: 1 },
        supportedEvidenceIds: { maxItems: 8 },
        reason: { maxLength: 400 },
        userFacingReason: { maxLength: 300 },
      });
      expect(service.generateObject.mock.calls[0][0].systemPrompt).toContain(
        'minimal set of supplied evidence items that directly supports answering the exact user question',
      );
      expect(service.generateObject.mock.calls[0][0].systemPrompt).toContain(
        'Use REWRITE_AND_RETRY only when typed evidence exists',
      );
      expect(service.generateObject.mock.calls[0][0].systemPrompt).toContain(
        'Transcript ASR may contain punctuation',
      );
    },
  );

  it('persists safe structured-call diagnostics from the sufficiency provider', async () => {
    const service = {
      generateObject: jest
        .fn()
        .mockImplementation(
          (input: { onDiagnostics?: (value: unknown) => void }) => {
            input.onDiagnostics?.({
              modelRole: 'CONTEXT_SUFFICIENCY',
              model: 'test/test/sufficiency',
              providerStatus: 200,
              attempt: 1,
            });
            return Promise.resolve({
              sufficient: true,
              confidence: 0.9,
              supportedEvidenceIds: ['e0'],
              reason: 'Supported.',
              recommendedAction: 'ANSWER',
            });
          },
        ),
    };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );

    await expect(
      useCase.execute(state({ evidenceText: 'Authorized evidence.' })),
    ).resolves.toMatchObject({
      diagnostics: {
        semanticCalls: [
          expect.objectContaining({
            modelRole: 'CONTEXT_SUFFICIENCY',
            providerStatus: 200,
            attempt: 1,
          }),
        ],
      },
    });
  });

  it('filters provider evidence IDs that were not supplied', async () => {
    const service = {
      generateObject: jest.fn().mockResolvedValue({
        sufficient: true,
        confidence: 1,
        availableEvidence: ['TRANSCRIPT'],
        missingEvidence: [],
        supportedEvidenceIds: ['e0', 'e99'],
        reason: 'Supported.',
        userFacingReason: '',
        recommendedAction: 'ANSWER',
      }),
    };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );

    await expect(
      useCase.execute(state({ evidenceText: 'Authorized evidence.' })),
    ).resolves.toMatchObject({ supportedEvidenceIds: ['e0'] });
  });

  it('preserves multiple valid support IDs while deduplicating them', async () => {
    const service = {
      generateObject: jest.fn().mockResolvedValue({
        sufficient: true,
        confidence: 0.9,
        supportedEvidenceIds: ['e0', 'e1', 'e0'],
        reason: 'Both supplied items directly support the relation.',
        userFacingReason: '',
        recommendedAction: 'ANSWER',
      }),
    };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );
    const multiEvidenceState = {
      ...state({ evidenceText: 'First support.' }),
      rerankedChunks: [
        {
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'First support.',
          chunkText: 'First support.',
          tags: [],
        },
        {
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'Second support.',
          chunkText: 'Second support.',
          tags: [],
        },
      ],
    } as RagChatWorkflowState;

    await expect(useCase.execute(multiEvidenceState)).resolves.toMatchObject({
      sufficient: true,
      supportedEvidenceIds: ['e0', 'e1'],
    });
  });

  it('fails closed when the semantic provider is unavailable', async () => {
    const service = {
      generateObject: jest.fn().mockRejectedValue(new Error('down')),
    };
    const fallbackConfig = {
      ...config,
      get: jest.fn((key: string) =>
        key === 'AI_ROUTER_FALLBACK_MODEL' ? 'test/test/fallback' : undefined,
      ),
    } as unknown as IAiApplicationConfig;
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      fallbackConfig,
    );

    await expect(
      useCase.execute(state({ evidenceText: 'Potential evidence.' })),
    ).resolves.toMatchObject({
      sufficient: false,
      confidence: 0,
      missingEvidence: [],
      supportedEvidenceIds: [],
      diagnostics: { providerStatus: 'ERROR', decisionSource: 'FAIL_CLOSED' },
    });
    expect(service.generateObject).toHaveBeenCalledTimes(1);
  });

  it('uses the configured router fallback after a transient provider error', async () => {
    const transientError = Object.assign(new Error('rate limited'), {
      code: 'STRUCTURED_COMPLETION_PROVIDER_ERROR',
      transient: true,
    });
    const service = {
      generateObject: jest
        .fn()
        .mockRejectedValueOnce(transientError)
        .mockResolvedValueOnce({
          sufficient: true,
          confidence: 0.9,
          supportedEvidenceIds: ['e0'],
          reason: 'The evidence directly supports the answer.',
          recommendedAction: 'ANSWER',
        }),
    };
    const fallbackConfig = {
      ...config,
      get: jest.fn((key: string) =>
        key === 'AI_ROUTER_FALLBACK_MODEL' ? 'test/test/fallback' : undefined,
      ),
    } as unknown as IAiApplicationConfig;
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      fallbackConfig,
    );

    await expect(
      useCase.execute(state({ evidenceText: 'Potential evidence.' })),
    ).resolves.toMatchObject({
      sufficient: true,
      diagnostics: {
        providerStatus: 'SUCCESS',
        decisionSource: 'LLM_FALLBACK',
        model: 'test/test/fallback',
      },
    });
    expect(service.generateObject).toHaveBeenCalledTimes(2);
    expect(service.generateObject).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ model: 'test/test/sufficiency' }),
    );
    expect(service.generateObject).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ model: 'test/test/fallback' }),
    );
  });

  it('fails closed when the configured fallback also fails', async () => {
    const transientError = Object.assign(new Error('rate limited'), {
      code: 'STRUCTURED_COMPLETION_PROVIDER_ERROR',
      transient: true,
    });
    const service = {
      generateObject: jest
        .fn()
        .mockRejectedValueOnce(transientError)
        .mockRejectedValueOnce(new Error('fallback unavailable')),
    };
    const fallbackConfig = {
      ...config,
      get: jest.fn((key: string) =>
        key === 'AI_ROUTER_FALLBACK_MODEL' ? 'test/test/fallback' : undefined,
      ),
    } as unknown as IAiApplicationConfig;
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      fallbackConfig,
    );

    await expect(
      useCase.execute(state({ evidenceText: 'Potential evidence.' })),
    ).resolves.toMatchObject({
      sufficient: false,
      confidence: 0,
      recommendedAction: 'REFUSE_NO_CONTEXT',
      diagnostics: { providerStatus: 'ERROR', decisionSource: 'FAIL_CLOSED' },
    });
    expect(service.generateObject).toHaveBeenCalledTimes(2);
  });

  it('does not require visual evidence when reelQuestionType is TRANSCRIPT_CONTENT even if VISUAL was listed in requiredEvidence', async () => {
    const service = {
      generateObject: jest.fn().mockResolvedValue({
        sufficient: true,
        confidence: 0.95,
        supportedEvidenceIds: ['reel:1:chunk:0'],
        reason: 'Transcript provides the answer.',
        recommendedAction: 'ANSWER',
      }),
    };
    const useCase = new CheckContextSufficiencyUseCase(
      service as never,
      config,
    );

    const transcriptState = {
      userMessage: 'What is said in the opening?',
      route: {
        needsRetrieval: true,
        reelQuestionType: 'TRANSCRIPT_CONTENT',
        requiredEvidence: ['TRANSCRIPT', 'VISUAL'],
      },
      rerankedChunks: [
        {
          id: 'reel:1:chunk:0',
          evidenceType: 'TRANSCRIPT',
          evidenceText: 'Hello world opening statement',
          chunkText: 'Hello world opening statement',
          tags: [],
        },
      ],
    } as unknown as RagChatWorkflowState;

    const result = await useCase.execute(transcriptState);
    expect(result.sufficient).toBe(true);
    expect(result.missingEvidence).toEqual([]);
    expect(result.diagnostics.decisionSource).toBe('LLM');
  });
});
