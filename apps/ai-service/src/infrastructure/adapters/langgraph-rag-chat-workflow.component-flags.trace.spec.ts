import { trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import {
  DEFAULT_RAG_EXPERIMENT_FLAGS,
  type RagExperimentFlags,
} from '@common/ai/rag-experiment-flags';
import { Logger } from '@nestjs/common';
import { LangfuseTracingService } from '../services/langfuse-tracing.service';
import { LangGraphRagChatWorkflowAdapter } from './langgraph-rag-chat-workflow.adapter';

/**
 * Same Langfuse tracing service the app uses, with an in-memory exporter instead of the Langfuse one, so the
 * spans a flag-off step produces can be read without sending anything to a Langfuse server.
 */
describe('component flags as seen in trace spans', () => {
  const exporter = new InMemorySpanExporter();
  let tracing: LangfuseTracingService;

  beforeAll(() => {
    process.env.LANGFUSE_ENABLED = 'true';
    process.env.LANGFUSE_PUBLIC_KEY = 'pk-test-local';
    process.env.LANGFUSE_SECRET_KEY = 'sk-test-local';
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({
        spanProcessors: [new SimpleSpanProcessor(exporter)],
      }),
    );
    tracing = new LangfuseTracingService();
  });
  beforeEach(() => {
    exporter.reset();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    delete process.env.LANGFUSE_ENABLED;
    delete process.env.LANGFUSE_PUBLIC_KEY;
    delete process.env.LANGFUSE_SECRET_KEY;
  });

  const adapterWith = (flags: RagExperimentFlags) => {
    const adapter = Object.create(
      LangGraphRagChatWorkflowAdapter.prototype,
    ) as Record<string, unknown> & {
      executionContexts: WeakMap<object, unknown>;
    };
    adapter.executionContexts = new WeakMap();
    adapter.logger = { log: jest.fn(), debug: jest.fn(), warn: jest.fn() };
    adapter.langfuseTracing = tracing;
    adapter.checkContextSufficiencyUseCase = {
      execute: jest
        .fn()
        .mockResolvedValue({ sufficient: true, recommendedAction: 'ANSWER' }),
    };
    const timings: Record<string, number> = {};
    adapter.executionContexts.set(timings, {
      tokenUsage: [],
      guardrailFindings: [],
      flags,
      skippedNodes: [],
      skipReasons: new Map(),
    });
    return { adapter, timings };
  };
  const spanNamed = (name: string) =>
    exporter.getFinishedSpans().find((s) => s.name === `rag.${name}`);
  const run = async (flags: RagExperimentFlags) => {
    const { adapter, timings } = adapterWith(flags);
    const node = (
      adapter.createContextSufficiencyNode as (
        t: object,
      ) => (s: unknown) => Promise<unknown>
    ).call(adapter, timings);
    await node({});
    return adapter;
  };

  it('with the flag on the sufficiency span is a normal span: no skipped marker', async () => {
    await run(DEFAULT_RAG_EXPERIMENT_FLAGS);
    const span = spanNamed('contextSufficiencyNode');
    expect(span).toBeDefined();
    expect(JSON.stringify(span!.attributes)).not.toContain('skipped');
  });

  it('with USE_SUFFICIENCY_CHECK=false the span exists and says it was skipped and why', async () => {
    const adapter = await run({
      ...DEFAULT_RAG_EXPERIMENT_FLAGS,
      USE_SUFFICIENCY_CHECK: false,
    });
    const span = spanNamed('contextSufficiencyNode');
    expect(span).toBeDefined();
    const attributes = JSON.stringify(span!.attributes);
    expect(attributes).toContain('skipped');
    expect(attributes).toContain('USE_SUFFICIENCY_CHECK=false');
    expect(
      (adapter.checkContextSufficiencyUseCase as { execute: jest.Mock })
        .execute,
    ).not.toHaveBeenCalled();
  });

  it('with USE_VERIFIER=false the verifier span says it was skipped and why', async () => {
    const { adapter, timings } = adapterWith({
      ...DEFAULT_RAG_EXPERIMENT_FLAGS,
      USE_VERIFIER: false,
    });
    const node = (
      adapter.createVerifierNode as (
        t: object,
      ) => (s: unknown) => Promise<unknown>
    ).call(adapter, timings);
    await node({});
    const attributes = JSON.stringify(spanNamed('verifierNode')?.attributes);
    expect(attributes).toContain('skipped');
    expect(attributes).toContain('USE_VERIFIER=false');
  });

  it('with USE_EVIDENCE_GUARDRAIL=false the screening leaves a skipped span', () => {
    const { adapter, timings } = adapterWith({
      ...DEFAULT_RAG_EXPERIMENT_FLAGS,
      USE_EVIDENCE_GUARDRAIL: false,
    });
    adapter.screenRagResultUseCase = { filterEvidence: jest.fn() };
    const chunks = [{ chunkText: 'Whisk the eggs.' }];
    expect(
      (adapter.guardEvidence as (c: unknown[], t: object) => unknown).call(
        adapter,
        chunks,
        timings,
      ),
    ).toBe(chunks);
    const attributes = JSON.stringify(
      spanNamed('evidenceGuardrail')?.attributes,
    );
    expect(attributes).toContain('USE_EVIDENCE_GUARDRAIL=false');
  });
});
