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

> **Status: v0.1 — the linter.** FlowProof is being built in phases (see the [roadmap](#roadmap)).
> **Available today:** static analysis (`flowproof lint`) over a workflow loaded from a JSON file or a live n8n instance. Scenario generation, safe execution, coverage scorecards, and record-and-replay are landing next.

## Why FlowProof

People build large n8n workflows (20–40+ nodes) and "test" them with a single happy-path run in the editor. That says almost nothing about production behavior. Real failures cluster where a smoke test never looks:

- **Data-contract mismatches** — a field is null and a downstream expression crashes.
- **External services misbehaving** — timeouts, 500s, 429s, malformed responses.
- **Untested branches** — an IF/Switch path that has never once executed.
- **Non-idempotent side effects** — a retry creates duplicate records or emails.
- **Loop/pagination bugs** — non-termination, mishandled empty batches.

n8n's own **Evaluations** feature targets _AI_ workflows (scoring probabilistic LLM output). FlowProof fills the other gap: **deterministic testing of ordinary business workflows** — structural, data-contract, branch-coverage, and failure-injection testing. It's complementary, not competitive.

## Install

> **Not yet on npm.** FlowProof is v0.1 and isn't published to the npm registry yet, so clone and build from source (below). Once published, the one-liner will be `npm i -g @flowproof/cli` (which installs the `flowproof` command — the bare `flowproof` package name is taken on npm, so the CLI publishes under the `@flowproof` scope).

Requirements: **Node ≥ 20** and **[pnpm](https://pnpm.io/installation)**.

```bash
# 1. Clone and build
git clone https://github.com/malharlakdawala/flowproof.git
cd flowproof
pnpm install
pnpm build

# 2a. Run it directly...
node packages/cli/dist/cli.js lint examples/workflows/buggy.json
#    ...or via the repo's convenience script:
pnpm flowproof lint examples/workflows/buggy.json

# 2b. Or expose `flowproof` on your PATH (no sudo, installs into your user dir):
cd packages/cli && pnpm link --global
flowproof lint ../../examples/workflows/buggy.json
```

> **Seeing `EACCES` / permission errors with `npm i -g`?** That's a global-npm-prefix permission issue on macOS/Linux, not a FlowProof problem. Prefer `pnpm link --global` (above), which installs into your home directory. See [npm's guide to fixing permissions](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally) if you want to fix the global prefix instead.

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

Programmatic use:

```ts
import { connect } from '@flowproof/connect';
import { lintWorkflow, formatReport } from '@flowproof/lint';

const model = await connect.file('./onboarding.json');
const report = lintWorkflow(model);
console.log(formatReport(report, 'pretty'));
process.exit(report.errorCount > 0 ? 1 : 0);
```

### What the linter catches

`no-unhandled-io`, `dangling-error-output`, `hardcoded-secret`, `leftover-pindata` (errors by default) · `unsafe-expression`, `hardcoded-url`, `no-retry-on-flaky-io`, `loop-no-termination-guard`, `orphan-node`, `deprecated-node-version` (warnings) · and more — all configurable and pluggable. See [`@flowproof/lint`](packages/lint/README.md).

## Packages

FlowProof is a pnpm monorepo. Each package is independently versioned and testable.

| Package                                      | Status     | Purpose                                                                                          |
| -------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------ |
| [`@flowproof/core`](packages/core)           | ✅ v0.1    | Normalized `WorkflowModel`, graph + fork analysis, expression extraction, node-behavior registry |
| [`@flowproof/connect`](packages/connect)     | ✅ v0.1    | Load workflows from a JSON file or a live n8n instance                                           |
| [`@flowproof/lint`](packages/lint)           | ✅ v0.1    | Static analysis engine + built-in rules                                                          |
| [`@flowproof/cli`](packages/cli)             | ✅ v0.1    | The CLI (installs the `flowproof` command)                                                       |
| [`@flowproof/scenarios`](packages/scenarios) | 🚧 Phase 2 | Branch-coverage scenario generation + stress menu                                                |
| [`@flowproof/mock`](packages/mock)           | 🚧 Phase 3 | pinData injection + egress proxy (safe execution)                                                |
| [`@flowproof/runner`](packages/runner)       | 🚧 Phase 3 | Docker + Cloud runners, determinism controls                                                     |
| [`@flowproof/assert`](packages/assert)       | 🚧 Phase 3 | Matchers + coverage scorecard                                                                    |
| [`@flowproof/report`](packages/report)       | 🚧 Phase 4 | Terminal / HTML / JUnit reporters                                                                |
| [`@flowproof/sdk`](packages/sdk)             | 🚧 Phase 4 | describe/it-style authoring API                                                                  |
| [`@flowproof/record`](packages/record)       | 🚧 Phase 5 | Record real executions → replayable tests                                                        |

## Roadmap

Built in phases; each phase is independently shippable.

- **Phase 0 — Scaffolding.** ✅ Monorepo, tooling, CI, example workflows.
- **Phase 1 — core + connect + lint.** ✅ _v0.1: a workflow linter._ ← **you are here**
- **Phase 2 — fork discovery + structural scenario generation.** `flowproof generate`.
- **Phase 3 — runner + mock + determinism + assert + scorecard.** _v0.2: generate + run + score._
- **Phase 4 — stress-scenario library + reporters + GitHub Action + SDK.** _v0.3: full core product._
- **Phase 5 — record & replay + CloudRunner.** _v0.4: the flagship differentiators._
- **Phase 6 — extensibility hardening, docs site, community node-behavior registry.** _v1.0._

## Development

```bash
pnpm install
pnpm build         # build all packages
pnpm test          # run the full test suite (Vitest)
pnpm typecheck     # project-wide type check
pnpm format        # prettier
```

Node ≥ 20 and pnpm are required.

## Contributing

FlowProof is designed for community extension — new lint rules, matchers, runners, and especially **node behaviors** (n8n ships new nodes constantly). See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © FlowProof contributors.
