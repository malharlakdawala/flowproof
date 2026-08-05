/**
 * @malharlakdawala/flowproof-scenarios
 *
 * Auto-discovers forks and generates deterministic scenarios so every branch a
 * workflow structurally allows is covered — and reports, with a reason, every
 * branch it cannot cover instead of guessing.
 *
 * A scenario is the arguments for one `compileWorkflow()` call, so the pipeline
 * reads:
 *
 * ```ts
 * const model = buildWorkflowModel(raw);
 * for (const s of generateScenarios(model).scenarios) {
 *   const { workflow } = compileWorkflow(model, s.fixtures, compileOptionsFor(s));
 *   await session.load(workflow);
 *   const covered = coveredBranches(model, await session.execute(workflow.id!));
 * }
 * ```
 *
 * Solving is fully deterministic: fixed sentinels, no clock, no randomness, no
 * model. AI fixture synthesis is a separate concern (issue #16), and the
 * universal stress menu (empty / malformed / external-failure / idempotency) is
 * still Phase 4.
 */
export * from './types.js';
export { generateScenarios, compileOptionsFor } from './generate.js';
export { parseLeftValue, describeRef, type LeftRef } from './refs.js';
export {
  parseIfConditions,
  parseFilterConditions,
  parseSwitchRule,
  switchRuleCount,
  type ConditionParse,
  type ParsedCondition,
} from './conditions.js';
export { solveCondition, distinctFromAll, type FieldWrite, type Solved } from './solve.js';
export {
  resolveOwner,
  cardinalityOwner,
  prerequisites,
  ownerKey,
  isWritable,
  hasCliStartableTrigger,
  type Owner,
  type OwnerKey,
  type WritableOwner,
  type Prerequisites,
} from './graph.js';
export {
  mergeRequirements,
  applyRequirement,
  scenarioName,
  EMPTY_REQUIREMENT,
  type Requirement,
  type Write,
  type Count,
} from './requirements.js';
