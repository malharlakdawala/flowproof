# @malharlakdawala/flowproof-assert

The coverage scorecard for [FlowProof](../../README.md) — the "X of Y branches covered" artifact, with a reason attached to every branch that is not covered.

> **Half of this package is implemented.** The scorecard is here. The matchers the name also promises — `toFinish`, `toHaveTakenBranch`, `toBeIdempotent` — are **not written yet**; do not import them.

```ts
import { buildWorkflowModel } from '@malharlakdawala/flowproof-core';
import { buildScorecard, formatScorecard } from '@malharlakdawala/flowproof-assert';

const model = buildWorkflowModel(rawWorkflowJson);
const card = buildScorecard(model, [{ name: 'happy-path', result }], {
  coverage: { branches: 80 },
});

process.stdout.write(formatScorecard(card, 'pretty', true));
process.exitCode = card.passed ? 0 : 1;
```

`results` accepts bare `RunResult`s too, auto-named `scenario-1…n`. Branch verdicts come from core's `branchCoverage` (issue #13), so nothing about reading a trace is re-implemented here; `options.mapCovered` can substitute a stricter mapper.

## Uncovered is not unreachable

Collapsing these two throws away the most valuable thing the tool can tell you, so they are separate statuses, separate blocks in the terminal output, and separate gates.

| Status        | Means                                                  | Who fixes it                  | In the denominator? |
| ------------- | ------------------------------------------------------ | ----------------------------- | ------------------- |
| `covered`     | A scenario exercised it.                               | —                             | yes                 |
| `uncovered`   | No scenario exercised it.                              | **you**, by adding a scenario | yes                 |
| `unreachable` | Nothing _can_ exercise it: no path from a trigger.     | **the workflow**              | no                  |
| `excluded`    | No trace can decide it, or `coverage.exclude` said so. | —                             | no                  |

Unreachable branches leave the coverage denominator (so fixing your tests can still reach 100%) and fail their own gate instead, `unreachable: 'error'` by default. Two guards keep a false "unreachable" — the worst thing this feature could print — out of the card:

- Reachability runs off the **declared** trigger set, never `WorkflowModel.triggers`, whose "no incoming main edge" fallback makes an orphan its own trigger. With no trigger-typed node the analysis declines to answer and records `analysis.reachability: 'skipped-no-trigger'`.
- Observed coverage always beats static analysis: a branch a run actually took is never reported unreachable.

Detection is deliberately shallow — it catches "no path reaches the fork node", not a contradictory condition or a fork sitting behind another fork's dead branch. Under-reporting is the safe direction.

## Every miss carries a reason

`BranchScore.reason` is absent only for covered branches. Otherwise:

| `CoverageReasonCode`   | Status        | Source      | Means                                                                     |
| ---------------------- | ------------- | ----------- | ------------------------------------------------------------------------- |
| `not-exercised`        | `uncovered`   | `static`    | Nothing took it, and nothing more is known.                               |
| `unsolvable`           | `uncovered`   | `generator` | The scenario solver could not build an input; see `reason.generatorCode`. |
| `no-path-from-trigger` | `unreachable` | `static`    | No execution can get to the fork node.                                    |
| `not-observable`       | `excluded`    | `static`    | No trace can decide it — a loop's `zero-items`, which n8n never records.  |
| `excluded-by-config`   | `excluded`    | `config`    | `coverage.exclude` named the branch key or its fork node.                 |

Precedence is root-cause-first: observed coverage → config → not observable → unreachable → the generator's refusal → a plain gap.

Pass `generateScenarios(model).unsolvable` straight through as `options.unsolvable`; the shape is structurally compatible and `buildScorecard` stamps `source: 'generator'` onto it, the same way `lintWorkflow` stamps `ruleId`/`severity` onto a bare rule finding.

```ts
buildScorecard(model, results, { unsolvable: generateScenarios(model).unsolvable });
// ✗ case 0         rule 0 has no conditions to invert
//        ↳ Add a condition, or drive this branch from an upstream node instead.
```

## Thresholds

```json
{ "coverage": { "branches": 80, "nodes": 50, "unreachable": "warn", "exclude": ["Batch Items"] } }
```

`branches` defaults to **100** — any uncovered branch fails, the stance lint takes on an error finding — and that is only defensible because branches no trace can decide are `excluded` rather than counted as misses. `nodes` is ungated unless set. Gates compare exact integer counts (`covered * 100 >= threshold * coverable`), never the rounded `percent`, so 99.9% cannot round up past a 100 gate; an empty denominator passes.

`evaluateThreshold(branchCounts, nodeCounts, threshold)` is pure, so a persisted card can be re-gated without re-running anything.

## Data and rendering are separate

`types.ts` is plain serializable data with no rendering in it, so the Phase-4 report package can consume a `Scorecard` for JUnit and HTML with no refactor. `format.ts` renders `pretty` and `json` only, from core's shared ANSI palette — the same one lint uses, so the two commands look like one tool. `generatedAt` is never printed, and `options.now` pins it for snapshot tests.
