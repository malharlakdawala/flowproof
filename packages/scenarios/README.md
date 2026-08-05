# @malharlakdawala/flowproof-scenarios

Deterministic branch-coverage scenario generation for [FlowProof](../../README.md).

Given a `WorkflowModel`, this works out what to feed a workflow so every branch of every fork gets taken — and, for every branch it cannot, says why in a sentence you can act on. No AI, no network, no API key: fixed sentinels only, so two runs on the same workflow produce byte-identical scenarios.

> The universal stress menu (empty / malformed / external-failure / idempotency) is still Phase 4. This package currently ships the branch solver.

## What a scenario is

Not a runner input. The runner's whole interface is `Session.load(workflow)` → `execute(id)`, so a scenario is **the arguments for one `compileWorkflow()` call**: `triggerInput`, `fixtures`, and an id. That is why `Scenario` is typed with mock's own `FixtureSet` / `FixtureItem`.

```ts
import { buildWorkflowModel, coveredBranches } from '@malharlakdawala/flowproof-core';
import { compileWorkflow } from '@malharlakdawala/flowproof-mock';
import { generateScenarios, compileOptionsFor } from '@malharlakdawala/flowproof-scenarios';

const model = buildWorkflowModel(rawWorkflowJson);
const { scenarios, unsolvable, allTargets } = generateScenarios(model);

for (const scenario of scenarios) {
  const { workflow } = compileWorkflow(model, scenario.fixtures, compileOptionsFor(scenario));
  await session.load(workflow);
  const covered = coveredBranches(model, await session.execute(workflow.id!));
  // scenario.targets is the claim; `covered` is the verdict.
}
```

`allTargets` is the disjoint union of the scenarios' `targets` and the `unsolvable` targets, so a branch is never silently dropped from the denominator. Branch keys are core's `branchKey(nodeName, branchId)` — `"Route By Tier::case-2"` — the same key `coveredBranches()` returns.

Scenarios that do not conflict share a run: a greedy set cover merges them, so the six solvable branches of `examples/workflows/branching.json` become three executions rather than six.

## Operator inversions

Each condition is re-parsed from `node.parameters` — not from `Branch.condition`, which keeps only the first condition and drops the combinator — and then inverted in both senses. `%s` below is the condition's `rightValue`.

| Operator                                        | to satisfy            | to fail               |
| ----------------------------------------------- | --------------------- | --------------------- |
| `equals`                                        | `%s`                  | `%s_flowproof`        |
| `notEquals`                                     | `%s_flowproof`        | `%s`                  |
| `gt` / `gte`                                    | `%s+1` / `%s`         | `%s` / `%s-1`         |
| `lt` / `lte`                                    | `%s-1` / `%s`         | `%s` / `%s+1`         |
| `contains` / `startsWith` / `endsWith`          | `%s`                  | a string lacking `%s` |
| `notContains` / `notStartsWith` / `notEndsWith` | a string lacking `%s` | `%s`                  |
| `empty`                                         | `""`                  | `"flowproof"`         |
| `notEmpty`                                      | `"flowproof"`         | `""`                  |
| `exists`                                        | `"flowproof"`         | field removed         |
| `notExists`                                     | field removed         | `"flowproof"`         |
| `true` / `false`                                | `true` / `false`      | `false` / `true`      |

Synthesized values match `operator.type`, so a `number` field gets `1` and a `dateTime` field gets a fixed `2020-01-01T00:00:00.000Z`. Legacy spellings (`isEmpty`, `largerEqual`, `notEqual`, …) are normalized; an unrecognised operator is refused rather than guessed at, because a wrong inverse produces a run that passes while testing nothing.

Loop cardinality and error branches are not conditions. `one-item` / `many-items` become an item count on the nearest writable ancestor, and an error branch becomes `fixtures[node] = { $error: { message } }` — the shape the compiler turns into a throwing Code node.

## When it refuses

Solvability is one rule, not a list of special cases: resolve the condition's `leftValue` to the node that _produces_ it, then ask whether FlowProof can write that node's output. A trigger is writable through `triggerInput`, a mocked (impure) node through `fixtures[name]`, and nothing else is writable at all — which is why "a condition on a Code node's output" is undecidable.

| `UnsolvableCode`             | Means                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `unreachable`                | No path from any trigger reaches the fork node.                                                               |
| `no-condition`               | The fork carries nothing to invert — a Switch rule with no conditions, the legacy IF shape.                   |
| `multi-condition`            | An AND/OR group of more than one condition.                                                                   |
| `computed-value`             | An expression on either side that will not be inverted (`{{$json.a + 1}}`, a method call).                    |
| `constant-value`             | The condition tests a literal; there is no field to assign.                                                   |
| `unsupported-operator`       | No deterministic inverse — `regex`, a date comparison, `gt` on a non-numeric value.                           |
| `not-writable`               | The producing node runs for real. Includes a manual trigger, whose `triggerInput` `compileWorkflow` discards. |
| `ambiguous-producer`         | `$json` has more than one upstream producer, so the owner is unclear.                                         |
| `prerequisite-unsolvable`    | An upstream branch the only path forces is itself unsolvable.                                                 |
| `cardinality-uncontrollable` | Something between the writable input and the loop changes the item count.                                     |
| `not-observable`             | Provably not observable in a CLI run — a loop's `zero-items`, since an empty item set never reaches the node. |

Every entry carries a short `reason` (what a report prints) and usually a `hint` (what to do instead). Where the graph leaves genuine doubt — an upstream Switch that reaches the fork from three different outputs — the caveat goes in `Scenario.notes` rather than being dropped, so a claim is never a silent lie.
