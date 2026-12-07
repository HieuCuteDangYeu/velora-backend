import { DEFAULT_RAG_EXPERIMENT_FLAGS } from '@common/ai/rag-experiment-flags';
import {
  currentExperimentFlags,
  runWithExperimentFlags,
} from './rag-experiment-scope';

describe('rag experiment scope', () => {
  it('is the defaults outside a scope', () => {
    expect(currentExperimentFlags()).toEqual(DEFAULT_RAG_EXPERIMENT_FLAGS);
  });

  it('two concurrent turns each see their own flags', async () => {
    const seen: Record<string, boolean> = {};
    const turn = (name: string, useReranker: boolean, delayMs: number) =>
      runWithExperimentFlags(
        { ...DEFAULT_RAG_EXPERIMENT_FLAGS, USE_RERANKER: useReranker },
        async () => {
          await new Promise((r) => setTimeout(r, delayMs));
          seen[name] = currentExperimentFlags().USE_RERANKER;
        },
      );
    await Promise.all([turn('off', false, 20), turn('on', true, 5)]);
    expect(seen).toEqual({ off: false, on: true });
    expect(currentExperimentFlags().USE_RERANKER).toBe(true);
  });

  it('folds the naive baseline into the effective flags', () => {
    return runWithExperimentFlags(
      { ...DEFAULT_RAG_EXPERIMENT_FLAGS, NAIVE_RAG: true },
      async () => {
        expect(currentExperimentFlags()).toMatchObject({
          USE_VERIFIER: false,
          USE_KEYWORD_BRANCH: false,
          USE_VECTOR_BRANCH: true,
        });
      },
    );
  });
});
