/**
 * @malharlakdawala/flowproof-mock
 *
 * Makes runs safe. Compiles impure nodes out of a workflow, replacing each with
 * a fixture emitter so no external call can happen, and fails loudly if any
 * impure node is left unmocked.
 *
 * Note: earlier drafts specified pinData injection. That does not work on the
 * CLI execution path — see docs/architecture.md and issue #8.
 */
export {
  compileWorkflow,
  assertCompiled,
  UnmockedNodesError,
  type Fixture,
  type FixtureItem,
  type FixtureError,
  type FixtureSet,
  type CompileOptions,
  type CompileResult,
} from './compile.js';
export {
  fieldContracts,
  scaffoldFixtures,
  unfilledFixtures,
  type FieldContracts,
} from './contracts.js';
