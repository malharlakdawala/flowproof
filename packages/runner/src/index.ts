/**
 * @malharlakdawala/flowproof-runner
 *
 * Runs compiled workflows and returns structured results.
 *
 * `LocalRunner` uses an n8n installed on this machine — fast, no Docker, but no
 * isolation. `DockerRunner` will add a throwaway container with network egress
 * blocked (issues #11, #12).
 *
 * Workflows must be compiled first (`@malharlakdawala/flowproof-mock`): n8n's
 * CLI can only start from a manual trigger, and nothing else stops an impure
 * node from making a real call.
 */
export { LocalRunner, type LocalRunnerOptions } from './local.js';
export {
  RunnerError,
  RunnerUnavailableError,
  NotStartableError,
  type Runner,
  type Session,
} from './types.js';
export { extractJsonBlock, parseJsonBlock, ExtractError } from './extract.js';
export { parseRunOutput, toRunResult } from './parse.js';
