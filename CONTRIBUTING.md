# Contributing to FlowProof

Thanks for helping make n8n workflows testable! FlowProof is built to be extended without forking.

## Getting set up

```bash
git clone https://github.com/malharlakdawala/flowproof.git
cd flowproof
pnpm install
pnpm build
pnpm test
```

Requirements: **Node ≥ 20** and **pnpm**.

## Repository layout

A pnpm monorepo (see the [architecture section of the README](README.md#packages)). The dependency direction must not cycle:

```
core ← connect, lint, scenarios, mock, assert
core + mock ← runner
core + connect ← record
core + assert ← report
(everything) ← sdk ← cli
```

`core` depends on nothing internal. Keep it that way.

## Ways to contribute

### Add a node behavior (most impactful)

n8n ships new nodes constantly. FlowProof's [node-behavior registry](packages/core/src/registry.ts) tells it whether a node is pure or impure, how its outputs fork, and whether it's mockable. Adding an entry is a small, high-value PR:

```ts
import { registerNodeBehavior } from '@malharlakdawala/flowproof-core';

registerNodeBehavior({
  type: 'n8n-nodes-base.someNewNode',
  purity: 'impure',
  mockable: true,
  retrySemantics: { supportsRetry: true },
});
```

Unknown node types default to **impure** (fail-safe), so a missing entry never makes tests unsafe — it just makes them less precise.

### Add a lint rule

Implement the `LintRule` interface in [`packages/lint/src/rules.ts`](packages/lint/src/rules.ts), add it to `builtinRules`, and cover it with a test in `lint.test.ts`. Pick a sensible `defaultSeverity` and always include a `hint` on how to fix.

## Standards

- **Every module ships with unit tests.** The library tests itself (Vitest). A change isn't done until `pnpm test` and `pnpm typecheck` pass.
- **No new runtime dependencies** without discussion — the toolkit stays lean.
- **Run `pnpm format`** before committing.
- **Conventional-ish commits** are appreciated (`feat:`, `fix:`, `docs:`), but clarity matters more than ceremony.

## Reporting bugs & ideas

Open an issue with a minimal reproduction — ideally a small workflow JSON that demonstrates the problem. The [`examples/`](examples) workflows are a good template.

## License

By contributing you agree your contributions are licensed under the [MIT License](LICENSE).
