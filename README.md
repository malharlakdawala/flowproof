<h1 align="center">FlowProof</h1>

<p align="center">
  <strong>Deterministic testing for n8n workflows.</strong><br>
  Lint them, auto-generate branch-coverage tests, run them safely, and get a scorecard of exactly what's untested.
</p>

<p align="center">
  <a href="https://github.com/malharlakdawala/flowproof/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/malharlakdawala/flowproof/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node >= 20" src="https://img.shields.io/badge/node-%E2%89%A5%2020-3fb950.svg">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6.svg">
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg"></a>
  <a href="https://github.com/malharlakdawala/flowproof/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22"><img alt="good first issues" src="https://img.shields.io/github/issues/malharlakdawala/flowproof/good%20first%20issue?label=good%20first%20issues&color=7057ff"></a>
  <a href="https://github.com/malharlakdawala/flowproof/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/malharlakdawala/flowproof?style=social"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#why-flowproof">Why</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <img src="assets/demo.svg" alt="flowproof lint output — flagging an unhandled impure node, a hardcoded secret, leftover pinData, and an orphan node" width="720">
</p>

<p align="center">
  <em>If FlowProof looks useful, a ⭐ helps others find it — and tells me to keep building the next phases.</em>
</p>

---

> **Status: v0.2.0 — branch coverage works end to end.**

**What works today**

| Command              | What it does                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `flowproof lint`     | Static analysis of exported workflow JSON. No n8n, no credentials, ~1s. The most finished part.                             |
| `flowproof compile`  | Rewrites every node that touches the outside world into a fixture emitter, so a workflow is safe to execute.                |
| `flowproof run`      | Executes the compiled copy and reports which nodes ran.                                                                     |
| `flowproof coverage` | Derives a scenario suite from the workflow's own IF/Switch conditions, runs all of it, and scores every fork with a reason. |

**What doesn't, yet**

- **Execution needs a local n8n** (`npm i -g n8n`, a ~2.5GB dependency). A containerised runner is [#11](https://github.com/malharlakdawala/flowproof/issues/11).
- **Network egress isn't blocked structurally** — the safety of `run` rests on the compiler having caught every impure node, not on the sandbox. [#12](https://github.com/malharlakdawala/flowproof/issues/12).
- **`flowproof generate` is still a stub.** `coverage` generates its suite internally; there's no command to emit scenarios yet.
- **No HTML/JUnit coverage reporters, no GitHub Action, no SDK, no record-and-replay.** See the [roadmap](#roadmap).

Stated plainly because a testing tool that overclaims is worse than one that doesn't exist.

## Why FlowProof

People build large n8n workflows (20–40+ nodes) and "test" them with a single happy-path run in the editor. That says almost nothing about production behavior. Real failures cluster where a smoke test never looks:

- **Data-contract mismatches** — a field is null and a downstream expression crashes.
- **External services misbehaving** — timeouts, 500s, 429s, malformed responses.
- **Untested branches** — an IF/Switch path that has never once executed.
- **Non-idempotent side effects** — a retry creates duplicate records or emails.
- **Loop/pagination bugs** — non-termination, mishandled empty batches.

n8n's own **Evaluations** feature targets _AI_ workflows (scoring probabilistic LLM output). FlowProof fills the other gap: **deterministic testing of ordinary business workflows** — structural, data-contract, branch-coverage, and failure-injection testing. It's complementary, not competitive.

## Install

Published on npm under the `@malharlakdawala/flowproof-*` scope. The CLI package installs a
command named `flowproof`:

```bash
# Global CLI
npm install -g @malharlakdawala/flowproof-cli
flowproof lint ./workflows/onboarding.json

# Or add the libraries to a project
npm install -D @malharlakdawala/flowproof-lint @malharlakdawala/flowproof-connect
```

> **npm currently serves 0.1.0, which is the linter only.** `compile`, `run` and
> `coverage` landed in 0.2.0 and are on `main` and tagged, but not yet on the registry —
> build from source for those (below). This note goes away once 0.2.0 publishes.

> **Hitting `EACCES` on `npm i -g`?** That's a global-npm-prefix permission issue on macOS/Linux, not a FlowProof problem — either [fix the npm prefix](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally) or use `pnpm add -g @malharlakdawala/flowproof-cli`, which installs into your home directory.

<details>
<summary>Or build from source</summary>

Requirements: **Node ≥ 20** and **[pnpm](https://pnpm.io/installation)**.

```bash
git clone https://github.com/malharlakdawala/flowproof.git
cd flowproof && pnpm install && pnpm build
pnpm flowproof lint examples/workflows/buggy.json
```

</details>

## Quick start

```bash
# Lint an exported workflow JSON
flowproof lint ./workflows/onboarding.json

# Emit JUnit for CI
flowproof lint ./workflows/onboarding.json --format junit --out flowproof-results.xml

# Lint a workflow straight from a live n8n instance (Cloud or self-hosted)
export N8N_URL=https://your-tenant.app.n8n.cloud   # or http://localhost:5678
export N8N_API_KEY=…                                # never printed to logs
flowproof lint --instance --workflow-id abc123

# Scaffold a config
flowproof init
```

**Run a workflow safely** — every impure node is compiled out first, so no external
service is contacted:

```bash
# First run writes a fixture template next to the workflow and stops
flowproof run ./workflows/onboarding.json
#   → wrote onboarding.fixtures.json — fields the workflow actually reads are
#     pre-filled as "TODO:<field>". Replace them and re-run.

flowproof run ./workflows/onboarding.json
#   Onboarding — success
#     ✓ Fetch Customer    [0]:1     1 item(s)
#     ✓ Check Plan Type   [0]:1 [1]:0
#     ✓ Send Welcome      [0]:1     1 item(s)
#
#     Never executed on this path
#       Notify Sales

# Inspect exactly what will run, without running it
flowproof compile ./workflows/onboarding.json
```

`run` needs an n8n available (`npm i -g n8n`, or `--n8n <path>`). Every impure node is
replaced with a fixture emitter before execution, and compilation fails loudly if any of
them is unmocked — so in practice nothing external is contacted.

To be precise about how strong that guarantee is: it rests on the compiler having
correctly identified every impure node, not on the sandbox. The execution environment is
not yet network-isolated, so a node the compiler failed to recognise _could_ reach out.
Making that structural — running with egress blocked, so a compiler miss produces a loud
failure instead of a real side effect — is
[#12](https://github.com/malharlakdawala/flowproof/issues/12), and it is the reason
`compile` refuses to emit an artifact it cannot fully account for.

**Score the branches** — `flowproof coverage` derives a scenario suite from the
workflow's own conditions, executes all of it in one n8n session, and reports which
forks were exercised, which were missed, and why.

Real output, reproducible from a workflow in this repo:

```bash
flowproof coverage examples/workflows/branching.json
# flowproof: executing 3 scenarios…
# FlowProof coverage — Branching — IF + Switch(3) + Loop
# file: examples/workflows/branching.json
#
# Is Active (if)                               2/2
#   ✓ true           ={{$json.body.status}} equals "active" (is-active-true, batch-items-many-items; output 0 emitted 1 item)
#   ✓ false          NOT (={{$json.body.status}} equals "active") (is-active-false; output 1 emitted 1 item)
#
# Route By Tier (switch)                       1/4
#   ✓ case 0         (is-active-true, batch-items-many-items; output 0 emitted 2 items)
#   ✗ case 1         rule 1 has no conditions to invert (output 1 emitted nothing)
#          ↳ Add a condition, or drive this branch from an upstream node instead.
#   ✗ case 2         rule 2 has no conditions to invert (output 2 emitted nothing)
#          ↳ Add a condition, or drive this branch from an upstream node instead.
#   ✗ fallback       rule 0 has no conditions to invert, so the fallback cannot be inverted
#          ↳ Add a condition, or drive this branch from an upstream node instead.
#
# Batch Items (loop)                           4/4
#   ✓ done           (is-active-true, batch-items-many-items; output 0 emitted 1 item)
#   ✓ loop           (is-active-true, batch-items-many-items; output 1 emitted 1 item)
#   – zero items     no execution trace can decide this branch (loop dispatched 1 item)
#          ↳ n8n records no run for a node it never fed, so there is nothing to read.
#   ✓ one item       (inferred; is-active-true; loop dispatched 1 item)
#   ✓ many items     (inferred; batch-items-many-items; loop dispatched 3 items)
#
# nodes: 6/6 executed (100%)
# ✖ 7/10 branches covered (70%), 3 uncovered, 1 excluded
#   error  branch coverage 70% is below the 100% threshold (7/10 covered)
#          ↳ Add scenarios for the branches listed above, or lower coverage.branches.

flowproof coverage ./wf.json --format json --out coverage.json
```

Three things in that output are load-bearing:

- **Each ✓ names the scenarios that earned it.** `is-active-true` and
  `batch-items-many-items` both reach `Is Active::true`; the suite is generated from
  the workflow's own conditions, not hand-written.
- **`(inferred; …)` is a weaker claim than a bare ✓.** n8n's trace records no
  input-item count, so a loop's cardinality is reconstructed by arithmetic rather
  than read off an output slot. Presenting the two identically would overstate what
  the run proved.
- **`–` is neither covered nor a miss.** A loop node absent from the trace could mean
  "fed zero items" or "never reached", and nothing distinguishes them — so
  `zero items` leaves the denominator instead of being counted as a failure.

The three ✗ branches here are honest limits, not bugs: that Switch routes on
`outputKey` rather than on conditions, so there is nothing for the solver to invert.
It says so instead of guessing.

**Uncovered is not unreachable, and the difference is the point.** A branch no scenario
took is a gap you can close by adding a test. A branch _nothing can reach_ is a bug in the
workflow — no test will ever cover it — so those leave the coverage denominator (fixing
your tests can still reach 100%) and fail a gate of their own instead. Coverage below the
threshold exits 1, the same code lint uses for error findings.

Configure the gate in `flowproof.config.json`; `branches` defaults to 100, i.e. any
uncovered branch fails:

```json
{ "coverage": { "branches": 80, "unreachable": "warn", "exclude": ["Batch Items"] } }
```

### Supported n8n versions

`flowproof lint` reads exported JSON and needs no n8n at all. Execution (`compile`, `run`,
`LocalRunner`) drives the n8n **CLI**, so it is tied to that CLI's surface:

| n8n            | Status                                                                 |
| -------------- | ---------------------------------------------------------------------- |
| **2.31.7**     | oldest supported — the version `examples/traces/` was captured against |
| **2.33.4**     | current stable                                                         |
| 2.32.x, 2.33.x | expected to work; only the two versions above are exercised in CI      |
| 1.x and ≤ 2.30 | unsupported                                                            |
| 3.x            | not yet supported — the contract test rejects it rather than guessing  |

That CLI surface is narrow, and it has already broken once: `n8n execute --file` was
removed, so FlowProof does `n8n import:workflow --input=<file>` and then
`n8n execute --id=<id> --rawOutput`. `packages/runner/src/contract.test.ts` asserts exactly
that much, so a future n8n that moves it fails there — with a message naming the flag —
instead of somewhere deep in a workflow run. CI runs it against pinned Docker images for
both ends of the supported range (the `e2e` job in `.github/workflows/ci.yml`).

To check your own n8n:

```bash
FLOWPROOF_E2E=1 pnpm vitest run packages/runner
FLOWPROOF_E2E=1 FLOWPROOF_N8N_PATH=/path/to/n8n pnpm vitest run packages/runner
```

Programmatic use:

```ts
import { connect } from '@malharlakdawala/flowproof-connect';
import { lintWorkflow, formatReport } from '@malharlakdawala/flowproof-lint';

const model = await connect.file('./onboarding.json');
const report = lintWorkflow(model);
console.log(formatReport(report, 'pretty'));
process.exit(report.errorCount > 0 ? 1 : 0);
```

### What the linter catches

`no-unhandled-io`, `dangling-error-output`, `hardcoded-secret`, `leftover-pindata` (errors by default) · `unsafe-expression`, `hardcoded-url`, `no-retry-on-flaky-io`, `loop-no-termination-guard`, `orphan-node`, `deprecated-node-version` (warnings) · and more — all configurable and pluggable. See [`@malharlakdawala/flowproof-lint`](packages/lint/README.md).

## Packages

FlowProof is a pnpm monorepo. Each package is independently versioned and testable.

| Package                                                      | Status     | Purpose                                                                                          |
| ------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------ |
| [`@malharlakdawala/flowproof-core`](packages/core)           | ✅ v0.1    | Normalized `WorkflowModel`, graph + fork analysis, expression extraction, node-behavior registry |
| [`@malharlakdawala/flowproof-connect`](packages/connect)     | ✅ v0.1    | Load workflows from a JSON file or a live n8n instance                                           |
| [`@malharlakdawala/flowproof-lint`](packages/lint)           | ✅ v0.1    | Static analysis engine + built-in rules                                                          |
| [`@malharlakdawala/flowproof-cli`](packages/cli)             | ✅ v0.1    | The CLI (installs the `flowproof` command)                                                       |
| [`@malharlakdawala/flowproof-scenarios`](packages/scenarios) | ✅ partial | Deterministic branch solver + scenario generation; stress menu pending                           |
| [`@malharlakdawala/flowproof-mock`](packages/mock)           | ✅ partial | Compiles impure nodes into fixture emitters; fixture scaffolding                                 |
| [`@malharlakdawala/flowproof-runner`](packages/runner)       | ✅ partial | `LocalRunner` + result parsing; Docker runner and egress guard pending                           |
| [`@malharlakdawala/flowproof-assert`](packages/assert)       | ✅ partial | Branch-coverage scorecard with thresholds; matchers pending                                      |
| [`@malharlakdawala/flowproof-report`](packages/report)       | 🚧 Phase 4 | Terminal / HTML / JUnit reporters                                                                |
| [`@malharlakdawala/flowproof-sdk`](packages/sdk)             | 🚧 Phase 4 | describe/it-style authoring API                                                                  |
| [`@malharlakdawala/flowproof-record`](packages/record)       | 🚧 Phase 5 | Record real executions → replayable tests                                                        |

## Roadmap

Built in phases; each phase is independently shippable.

- **Phase 0 — Scaffolding.** ✅ Monorepo, tooling, CI, example workflows.
- **Phase 1 — core + connect + lint.** ✅ _v0.1: a workflow linter._
- **Phase 2 — fork discovery + structural scenario generation.** ✅ Fork discovery and the
  deterministic branch solver landed in 0.2.0. A standalone `flowproof generate` command
  has not — `coverage` generates its suite internally.
- **Phase 3 — runner + mock + determinism + assert + scorecard.** ✅ _v0.2: run + score._
  ← **you are here.** Remaining: a containerised runner
  ([#11](https://github.com/malharlakdawala/flowproof/issues/11)) and a structural egress
  guard ([#12](https://github.com/malharlakdawala/flowproof/issues/12)), so execution
  still needs a local n8n.

> **Build order note:** Phase 3 (execution) was built **before** Phase 2 (generation).
> Generating scenarios before anything could run them would have meant designing the
> `Scenario` type blind — the runner's real requirements should define it, and they did:
> a `Scenario` turned out to be the arguments for one `compileWorkflow()` call, not a
> runner input at all. Tracked in
> [#17](https://github.com/malharlakdawala/flowproof/issues/17). Phase numbers are kept
> as-is so existing issue labels stay meaningful.

- **Phase 4 — stress-scenario library + reporters + GitHub Action + SDK.** _v0.3: full core product._
- **Phase 5 — record & replay + CloudRunner.** _v0.4: the flagship differentiators._
- **Phase 6 — extensibility hardening, docs site, community node-behavior registry.** _v1.0._

## Development

```bash
pnpm install
pnpm build         # build all packages
pnpm test          # run the full test suite (Vitest)
pnpm test:coverage # …with the coverage report and thresholds
pnpm typecheck     # project-wide type check
pnpm format        # prettier
```

Node ≥ 20 and pnpm are required.

## Contributing

FlowProof is designed for community extension — new lint rules, matchers, runners, and especially **node behaviors** (n8n ships new nodes constantly). See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © FlowProof contributors.
