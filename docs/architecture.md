# Architecture

FlowProof is a `pnpm` monorepo with strict, acyclic package boundaries so pieces
build and test independently and plugins have stable surfaces to bind to.

## Package dependency graph

```
core        (depends on nothing internal)
  ├── connect
  ├── lint
  ├── scenarios
  ├── mock
  └── assert
runner   → core + mock
record   → core + connect
report   → core + assert
sdk      → everything
cli      → sdk (today: core + connect + lint)
```

## The pipeline

```
WorkflowSource ──(connect)──> WorkflowModel
                                  │
                 ┌────────────────┼─────────────────┐
                 ▼                ▼                 ▼
              (lint)        (scenarios)          (record)
            LintReport   Scenario[] (gen)      Scenario[] (captured)
                                  │
                                  ▼
                          for each Scenario:
                   (runner + mock + determinism) ─> RunResult
                                  │
                                  ▼
                        (assert) ─> pass/fail + coverage
                                  │
                                  ▼
                        (report) ─> terminal / HTML / JUnit  +  Scorecard
```

## The spine: the domain model

Everything hangs off `@malharlakdawala/flowproof-core`'s `WorkflowModel` — a normalized,
immutable, source-independent representation of a workflow: nodes (indexed by
id **and** name, since n8n keys connections by name), typed edges that preserve
output index and connection type, discovered **forks** (the units of branch
coverage), extracted expressions, and a **node-behavior registry** that
classifies each node type's purity and fork semantics. Unknown node types
default to impure — a fail-safe so FlowProof never treats an unknown external
node as safe to run for real.

## n8n integration notes

- FlowProof treats n8n as a **black box** via public interfaces only (JSON export
  shape + public REST API + the `n8n execute` CLI). It never forks n8n internals.
- The public REST API has **no** clean synchronous "run and return result"
  endpoint, so execution (Phase 3) uses the `n8n execute` CLI inside a throwaway
  container (DockerRunner) or trigger-and-poll against a live instance (CloudRunner).
- **`n8n execute --file` no longer exists.** The runner must
  `n8n import:workflow --input=…` and then `n8n execute --id=… --rawOutput`.
  Import overwrites any workflow with a matching ID, which is harmless in a
  throwaway environment but means compiled workflows should carry a synthetic ID.
- **`--rawOutput` is not pure JSON.** Startup logging precedes the payload on
  stdout, and a failed run appends a stack trace after it, so `JSON.parse(stdout)`
  throws. Extraction needs string-aware brace matching. Captured samples live in
  [`examples/traces/`](../examples/traces/).

### Mocking: compile, don't pin

Earlier drafts of this document specified **pinData injection** as the mocking
mechanism. That approach does not work, and it fails silently — see
[issue #8](https://github.com/malharlakdawala/flowproof/issues/8) for the full
evidence.

In short: `n8n execute` runs with `executionMode: 'cli'`, and n8n's
`workflow-runner.ts` only populates pin data for `['manual', 'evaluation']`. On
the CLI path pin data is discarded without warning, so every impure node executes
for real. This was reproduced against n8n 2.31.7 — an `httpRequest` node with pin
data supplied made a real network call.

FlowProof instead **compiles** the workflow before import. Each impure node is
replaced by a `Set` (or `Code`) node that emits the fixture payload, **keeping the
original node name** so downstream expressions such as
`$node["HTTP Request"].json.id` resolve unchanged. Verified working.

This is stronger than pinning would have been:

- Works in every execution mode, not just `manual`
- Depends only on the public workflow JSON shape
- Egress becomes impossible **by construction** — the external node isn't in the
  executed graph at all
- Sidesteps pinData's own limits (single-main-output nodes only, no binary data)

The trade-off: the executed graph is not byte-identical to production, so a
replaced node's `retryOnFail` / `onError` semantics are no longer exercised on the
real node. FlowProof tests the **data flow**; retry and error paths are covered by
dedicated error-injection fixtures that compile to a throwing node.

The user's saved workflow is still never mutated — compilation produces a separate
artifact.

### Safety

Network egress is blocked at the container level (`--network none`) regardless of
compilation. A node that somehow survives compilation must be _unable_ to reach the
outside world, not merely expected not to. See
[issue #12](https://github.com/malharlakdawala/flowproof/issues/12).

See the full design spec for the verified n8n reference (Appendix A).
