'use strict';
/**
 * The existing judge (scripts/ops/rag-judge-prompts.cjs + run-claude-rag-judge.cjs) used as the baseline: same prompts,
 * same schema, same model, run through the async transport. Its per-item "overall" score is the mean of the three
 * dimensions the pilot scripts report (factualCorrectness, responseRelevancy, faithfulness), as in judge-pilot-pair.cjs.
 */
const path = require('node:path');
const { REPO_ROOT } = require('../../lib/run-harness.cjs');
const { buildDimensionPrompt } = require(path.join(REPO_ROOT, 'scripts/ops/rag-judge-prompts.cjs'));

const DIMENSIONS = ['factualCorrectness', 'responseRelevancy', 'faithfulness'];

const schemaFor = (dimension) => ({
  type: 'object', additionalProperties: false, required: [dimension],
  properties: { [dimension]: { type: 'object', additionalProperties: false, required: ['score', 'reasoning'],
    properties: { score: { type: 'number', minimum: 0, maximum: 1 }, reasoning: { type: 'string', maxLength: 500 } } } },
});

async function oldJudgeOnce(judge, c, response) {
  const base = {
    question: c.question, generatedAnswer: response.answer, referenceAnswer: c.referenceAnswer, answerType: c.answerType,
    policyAssertions: c.raw.expectedOutput.assertions, expectedEvidenceTypes: c.raw.expectedOutput.expectedEvidenceTypes,
    context: response.citations,
  };
  const dims = {};
  await Promise.all(DIMENSIONS.map(async (d) => {
    const out = await judge.json(buildDimensionPrompt(d, base), schemaFor(d));
    const score = out?.[d]?.score;
    if (typeof score !== 'number' || score < 0 || score > 1) throw new Error(`old judge returned an invalid ${d} score`);
    dims[d] = score;
  }));
  return { dims, score: DIMENSIONS.reduce((s, d) => s + dims[d], 0) / DIMENSIONS.length };
}

module.exports = { DIMENSIONS, oldJudgeOnce, schemaFor };
