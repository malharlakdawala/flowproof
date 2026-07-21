/**
 * @malharlakdawala/flowproof-sdk
 *
 * The ergonomic public API for power users: defineSuite/connect/generate/stress/expect. Re-exports every package.
 *
 * STATUS: planned for Phase 4 (see the roadmap in the repo README).
 * This package is an intentional skeleton so the monorepo dependency graph is
 * complete and downstream packages can bind to a stable name from day one.
 */

/** Marker export so the module is non-empty and importable while unimplemented. */
export const PACKAGE = '@malharlakdawala/flowproof-sdk';
export const STATUS = 'planned:Phase-4' as const;
