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

Everything else in FlowProof (`connect`, `lint`, `scenarios`, …) builds on this package. `core` depends on nothing internal.
