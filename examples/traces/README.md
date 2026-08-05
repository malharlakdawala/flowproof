# Execution traces

Real `n8n execute --rawOutput` captures, for building and testing the execution-trace
parser (#13) and the runner's stdout extraction (#11).

Captured against **n8n 2.31.7**, Node 24, `executionMode: cli`.

| Trace                | Source workflow                   | What it captures                                                                                                                 |
| -------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `compiled-success.*` | `workflows/compiled-success.json` | Clean success. An impure node compiled to a `Set` node keeping its original name; the downstream expression resolves against it. |
| `http-error.*`       | `workflows/http-error.json`       | Node failure. An `httpRequest` node hitting a refused connection, with the resulting `resultData.error`.                         |
| `if-branch.*`        | `workflows/if-branch.json`        | Branch routing. An IF node taking the `true` output; the `false` target never runs.                                              |

Each trace has two files:

- **`*.raw.txt`** — stdout exactly as `n8n execute --rawOutput` produced it, log noise and
  all. Use these to test extraction.
- **`*.json`** — the JSON payload after extraction. Use these to test parsing.

The `.raw.txt` files are byte-exact captures. The `.json` files are derived — extracted from
the raw stdout and then run through the repo's Prettier config — so compare **parsed values**
against them, never bytes.

Local absolute paths in stack traces have been replaced with `<N8N_INSTALL>` / `<SPIKE>`.
Nothing else is modified.

## Why the `.raw.txt` files matter

`--rawOutput` is documented as emitting "only JSON data without additional text". **It does
not.** Startup logging goes to stdout ahead of the payload:

```
n8n Task Broker ready on 127.0.0.1, port 5679
Failed to start Python task runner in internal mode. …
[license SDK] Skipping renewal on init: renewOnInit is disabled in config
====================================
{
  "data": { … }
```

`JSON.parse(stdout)` throws. On a failed run the payload is _also_ followed by a stack trace
and a trailing human-readable line, so trimming from the last `====` doesn't work either —
see `http-error.raw.txt`.

The extractor must locate the JSON block and brace-match to its close, string-aware so braces
inside string literals don't miscount. Setting `N8N_DIAGNOSTICS_ENABLED=false` and
`N8N_VERSION_NOTIFICATIONS_ENABLED=false` does **not** remove these lines, and a future n8n
version will add new ones — so don't depend on a quiet stdout.

## Trace shape

Per-node results live at `data.resultData.runData`, keyed by **node name**. Each node holds an
array of runs; each run has `data.main[outputIndex]`, an array of items per output slot.

From `if-branch.json`:

```
Seed          -> [0]:[{"amount":150}]
Check Amount  -> [0]:[{"amount":150}]   [1]:[]
Big           -> [0]:[{"size":"big"}]
```

Three states must be distinguished, and they mean different things for coverage:

| State                      | Meaning                         |
| -------------------------- | ------------------------------- |
| slot has items             | that output fired               |
| slot is `[]` or `null`     | node ran, emitted nothing there |
| node absent from `runData` | node never ran at all           |

`Check Amount -> [1]:[]` is the IF node's untaken `false` output. `Small` is absent entirely.
So IF/Switch branch coverage reads directly off slot occupancy — no inference needed.

No capture here exercises a Filter, a splitInBatches loop, a Switch, or a taken error output —
`if-branch` is the only trace containing a fork at all. Those coverage paths (see
`packages/core/src/coverage.ts`) are therefore tested against synthetic payloads shaped like
these captures, until real traces are recorded the way **Regenerating** below describes.

Top-level fields:

- `status` — `"success"` \| `"error"`
- `mode` — `"cli"` on this path
- `finished` — `true` on success, **`undefined` (not `false`) on error**; check truthiness
- `data.resultData.error` — `{ node: { name }, message }` when a node failed

## Regenerating

These were produced with a local n8n (no Docker):

```bash
export N8N_USER_FOLDER=/tmp/n8n-fixtures
n8n import:workflow --input=examples/traces/workflows/if-branch.json
n8n execute --id=spikebranch0001 --rawOutput > if-branch.raw.txt
```

Note `n8n execute --file` no longer works — import first, then execute by ID.
