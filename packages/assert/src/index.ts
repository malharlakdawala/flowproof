/**
 * @malharlakdawala/flowproof-assert
 *
 * The coverage scorecard — the headline "X of Y branches covered" artifact, with
 * a reason attached to every branch that is not covered, and a hard line between
 * a branch no test reached (a gap to fill) and a branch nothing *can* reach (a
 * bug in the workflow).
 *
 * The data model (`types.ts`) is strictly separate from its rendering
 * (`format.ts`), so the Phase-4 report package can consume a `Scorecard` for
 * JUnit and HTML with no refactor.
 *
 * STATUS: scorecard implemented (issue #15). The matchers this package is also
 * chartered for — `toFinish`, `toHaveTakenBranch`, `toBeIdempotent` — are not
 * written yet; see the roadmap in the repo README.
 */
export * from './types.js';
export {
  buildScorecard,
  allBranches,
  unreachableBranches,
  isObservable,
  type ScenarioRun,
  type BuildScorecardOptions,
} from './coverage.js';
export {
  resolveThreshold,
  evaluateThreshold,
  meetsPercent,
  DEFAULT_COVERAGE_CONFIG,
} from './threshold.js';
export { formatScorecard, formatPretty, formatJson, type ScorecardFormat } from './format.js';
