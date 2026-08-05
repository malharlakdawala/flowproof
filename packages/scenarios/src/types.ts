/**
 * Public data types for scenario generation (spec Phase 2, issue #14).
 *
 * A {@link Scenario} is deliberately *not* a runner input. The runner's whole
 * interface is `Session.load(workflow: RawN8nWorkflow)` → `execute(id)`
 * (`packages/runner/src/types.ts`), so nothing it accepts could carry scenario
 * data. What a scenario actually is, is **the arguments for one
 * `compileWorkflow()` call**: the only knobs that exist are `fixtures`,
 * `opts.triggerInput` and `opts.workflowId` / `workflowName`
 * (`packages/mock/src/compile.ts`). Everything else would be decoration that
 * silently never reaches n8n.
 *
 * That is also why the fixture fields are typed with mock's own `FixtureSet` /
 * `FixtureItem` rather than `Record<string, unknown>`: the CLI already has to
 * launder the looser shape with `fixtures as never`
 * (`packages/cli/src/commands/compile.ts`), and propagating that into a second
 * package would make the mismatch permanent.
 */
import type { ForkKind } from '@malharlakdawala/flowproof-core';
import type { FixtureItem, FixtureSet } from '@malharlakdawala/flowproof-mock';

/**
 * `"<fork node name>::<branch id>"` — e.g. `Route By Tier::case-2`.
 *
 * The same key {@link https://github.com/malharlakdawala/flowproof/issues/13 #13}'s
 * `coveredBranches()` returns, so a scorecard can set-difference claimed
 * targets against covered ones with no translation. Build and split these with
 * core's `branchKey` / `parseBranchKey`, which own the `"::"` separator; this
 * package deliberately does not ship a second pair of helpers.
 */
export type BranchTarget = string;

/**
 * One deterministic run: the arguments for a single `compileWorkflow()` call,
 * plus the branches that call is meant to exercise.
 */
export interface Scenario {
  /**
   * Stable slug, unique within a {@link GenerationResult}. Constrained to
   * `[a-z0-9-]` because it becomes a `workflowId`, and `LocalSession.load`
   * turns that into a filename (`${workflow.id}.json`).
   */
  name: string;
  /** One line: what this input proves. */
  description: string;
  /** Items the compiled trigger emits. Feeds `CompileOptions.triggerInput`. */
  triggerInput: FixtureItem[];
  /** Node name → payload, exactly what `compileWorkflow()` takes. */
  fixtures: FixtureSet;
  /**
   * Branches this scenario is designed to exercise. A claim, not a proof — the
   * run is what settles it, via core's `coveredBranches()`.
   */
  targets: BranchTarget[];
  /** Assumed but not proved — e.g. an unpinned Switch on the path. */
  notes: string[];
}

/**
 * Stable reason categories, for grouping. {@link UnsolvableBranch.reason} is
 * the human-readable text that goes on screen.
 */
export type UnsolvableCode =
  /** No path from any trigger reaches the fork node. */
  | 'unreachable'
  /** The fork carries no parseable condition to invert. */
  | 'no-condition'
  /** An AND/OR group of more than one condition. */
  | 'multi-condition'
  /** A `leftValue` or `rightValue` expression we will not invert. */
  | 'computed-value'
  /** `leftValue` is a literal — there is no field to assign. */
  | 'constant-value'
  /** The operator has no deterministic inverse. */
  | 'unsupported-operator'
  /** The node producing the value is not one FlowProof can write. */
  | 'not-writable'
  /** `$json` has more than one upstream producer, so the owner is unclear. */
  | 'ambiguous-producer'
  /** An upstream branch that the only path forces is itself unsolvable. */
  | 'prerequisite-unsolvable'
  /** How many items reach the node cannot be controlled. */
  | 'cardinality-uncontrollable'
  /** Provably not observable in a CLI run, whatever the input. */
  | 'not-observable';

export interface UnsolvableBranch {
  /** `"<node name>::<branch id>"`. */
  target: BranchTarget;
  nodeName: string;
  branchId: string;
  kind: ForkKind;
  code: UnsolvableCode;
  /**
   * Short lowercase phrase with no trailing period — a report renders it as
   * `unsolvable: <reason>`. Kept under ~70 characters so it fits a table
   * column, except where it has to quote a node name.
   */
  reason: string;
  /** What the user can do instead. Mirrors lint's `RuleFinding.hint`. */
  hint?: string;
}

export interface GenerationResult {
  scenarios: Scenario[];
  unsolvable: UnsolvableBranch[];
  /**
   * Every branch of every fork, solvable or not — the coverage denominator.
   * Invariant: this is the disjoint union of the scenarios' targets and the
   * unsolvable targets, so a branch is never silently dropped.
   */
  allTargets: BranchTarget[];
}

export interface GenerateOptions {
  /**
   * Baseline fixtures, typically the workflow's fixtures file. Deep-cloned,
   * then overridden per scenario. Defaults to a minimal `[{ json: {} }]` for
   * every node that needs one — deliberately *not* `scaffoldFixtures()`, whose
   * `TODO:` placeholders would sit in the very fields the solver writes and
   * would then trip `unfilledFixtures()` downstream.
   */
  fixtures?: FixtureSet;
  /** Item count used for a loop's `many-items` target. Default 3. */
  manyItems?: number;
}
