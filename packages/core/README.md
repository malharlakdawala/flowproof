# @malharlakdawala/flowproof-core

The domain model at the heart of [FlowProof](../../README.md).

Turns raw n8n workflow JSON into a normalized, immutable `WorkflowModel`:

- **Nodes** indexed by both `id` and `name` (n8n keys connections by name).
- **Typed edges** preserving output index and connection type (`main` / `error`).
- **Forks** — every IF / Switch / Filter / loop / error output, the units of branch coverage.
- **Expressions** — every `={{ … }}` with best-effort field references.
- **Node-behavior registry** — purity (pure vs impure) and fork semantics per node type, community-extensible. Unknown types default to impure (fail-safe).

```ts
import { buildWorkflowModel } from '@malharlakdawala/flowproof-core';

const model = buildWorkflowModel(rawWorkflowJson);
console.log(model.forks); // discovered branch-coverage targets
```

## Branch coverage

Given a `RunResult` (the runner parses one out of `n8n execute --rawOutput`), core maps the execution trace back onto the forks it exercised:

```ts
import { coveredBranches, branchCoverage } from '@malharlakdawala/flowproof-core';

coveredBranches(model, result); // Set { 'Check Amount::true' }
branchCoverage(model, result); // every branch, with a verdict and its provenance
```

Coverage keys are `"<node name>::<branch id>"` — build and split them with `branchKey` / `parseBranchKey` rather than by hand.

Not every verdict is equally well founded, so each entry from `branchCoverage` carries an `evidence` field. n8n records item arrays per output slot but no input counts, so some branches can only be reconstructed:

| Fork kind                               | Evidence   | Why                                                                                                                       |
| --------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| IF, Switch, loop `done`/`loop`          | `observed` | The taken branch is the output slot that held items; a node that never ran is absent from the trace entirely.             |
| error                                   | `observed` | The failing node records no output data at all, so the verdict comes from its run status plus `onError`.                  |
| Filter `filtered-out`, loop cardinality | `inferred` | Dropped items and loop item counts are not recorded anywhere — they are arithmetic over neighbouring nodes' output slots. |

A third value, `unobservable`, means the trace cannot decide: `covered` is `false`, but it is **not** a genuine miss and reporters must not count it as one. The main case is a loop absent from the trace, where "reached with zero items" and "never reached" are indistinguishable.

## Reachability

```ts
import { reachabilityFromTriggers } from '@malharlakdawala/flowproof-core';

const { reachable, analyzable } = reachabilityFromTriggers(model);
```

One BFS from the **declared** trigger set — nodes whose type is a trigger, not `model.triggers`, whose "no incoming main edge" fallback makes an orphan its own trigger and therefore trivially reachable. When no node is a trigger, `analyzable` is `false` and `reachable` is empty: the answer is "don't know", never "unreachable". Traversal deliberately passes _through_ disabled nodes, because n8n does too.

This is what lets a coverage report separate a branch no test reached from a branch nothing _can_ reach. Prefer it to `pathsToBranch()`, which enumerates simple paths, caps at 200 of them, and returns duplicates under cycles.

## Terminal palette

`palette(color)` returns the shared ANSI `Palette`, or one whose every key is `''` when colour is off, so a renderer interpolates `${c.red}…${c.reset}` unconditionally and `--no-color` needs no branching. It lives here because `core` is the only package every reporter already depends on; one palette beats four lookalikes.

Everything else in FlowProof (`connect`, `lint`, `scenarios`, `assert`, …) builds on this package. `core` depends on nothing internal.
