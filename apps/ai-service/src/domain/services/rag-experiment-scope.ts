import { AsyncLocalStorage } from 'node:async_hooks';
import {
  effectiveRagExperimentFlags,
  resolveRagExperimentFlags,
  type RagExperimentFlags,
} from '@common/ai/rag-experiment-flags';

/**
 * The component flags of the turn being served. The workflow sets them once per turn; retrieval code reads
 * them here instead of threading a parameter through every call between the workflow and the index. Outside
 * a scope (a script, another caller) the flags come from the process environment, which is the defaults
 * unless someone set USE_* variables.
 */
const storage = new AsyncLocalStorage<RagExperimentFlags>();

export function runWithExperimentFlags<T>(
  flags: RagExperimentFlags,
  work: () => Promise<T>,
): Promise<T> {
  return storage.run(flags, work);
}

/** Flags as the pipeline acts on them (the naive baseline folded in). */
export function currentExperimentFlags(): RagExperimentFlags {
  return effectiveRagExperimentFlags(
    storage.getStore() ?? resolveRagExperimentFlags({}).flags,
  );
}
