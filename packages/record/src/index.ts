/**
 * @malharlakdawala/flowproof-record
 *
 * Captures a real execution (trigger input + each impure response) and emits a runnable regression test. Secrets redacted on capture.
 *
 * STATUS: planned for Phase 5 (see the roadmap in the repo README).
 * This package is an intentional skeleton so the monorepo dependency graph is
 * complete and downstream packages can bind to a stable name from day one.
 */

/** Marker export so the module is non-empty and importable while unimplemented. */
export const PACKAGE = '@malharlakdawala/flowproof-record';
export const STATUS = 'planned:Phase-5' as const;
