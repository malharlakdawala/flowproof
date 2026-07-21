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
- Mocking (Phase 3) is primarily **pinData injection** — n8n's own mechanism for
  replaying a node's output — so the runner stays a black box and the user's saved
  workflow is never mutated.

See the full design spec for the verified n8n reference (Appendix A).
