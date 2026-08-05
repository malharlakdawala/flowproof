/** Public API for @malharlakdawala/flowproof-core. */
export * from './types.js';
export { buildWorkflowModel, WorkflowValidationError, type BuildOptions } from './model.js';
export {
  NodeBehaviorRegistry,
  defaultRegistry,
  registerNodeBehavior,
  isAnnotationNode,
  type NodeBehavior,
} from './registry.js';
export { extractExpressions, extractReferencedFields, isExpressionString } from './expressions.js';
export { buildForks } from './forks.js';
export {
  getRun,
  didRun,
  didEmit,
  type RunResult,
  type NodeRun,
  type RunItem,
} from './execution.js';
export {
  coveredBranches,
  branchCoverage,
  branchKey,
  parseBranchKey,
  inputItemCount,
  type BranchCoverage,
  type BranchKey,
  type CoverageEvidence,
} from './coverage.js';
export { reachabilityFromTriggers, type ReachabilityResult } from './reachability.js';
export { palette, ANSI, type Palette } from './style.js';
