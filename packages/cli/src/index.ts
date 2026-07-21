/**
 * Programmatic API for the FlowProof CLI package. Importing this module does
 * NOT run the CLI (that lives in ./cli.ts, the bin entry).
 */
export { runLintCommand, type LintCommandArgs } from './commands/lint.js';
export { runInitCommand } from './commands/init.js';
export { loadConfig, type FlowProofConfig } from './config.js';
export { resolveSource, loadModel, describeSource, type SourceArgs } from './source.js';
