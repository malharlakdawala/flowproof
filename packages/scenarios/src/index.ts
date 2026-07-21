/**
 * @malharlakdawala/flowproof-scenarios
 *
 * Auto-discovers forks and generates the minimal set of scenarios so every branch is covered, plus a universal stress-scenario menu (empty / malformed / external-failure / idempotency).
 *
 * STATUS: planned for Phase 2 (see the roadmap in the repo README).
 * This package is an intentional skeleton so the monorepo dependency graph is
 * complete and downstream packages can bind to a stable name from day one.
 */

/** Marker export so the module is non-empty and importable while unimplemented. */
export const PACKAGE = '@malharlakdawala/flowproof-scenarios';
export const STATUS = 'planned:Phase-2' as const;
