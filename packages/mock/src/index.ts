/**
 * @malharlakdawala/flowproof-mock
 *
 * Makes runs safe. Injects pinData for impure nodes and proxies egress; the auto-mock guard fails loudly if any impure node is unmocked.
 *
 * STATUS: planned for Phase 3 (see the roadmap in the repo README).
 * This package is an intentional skeleton so the monorepo dependency graph is
 * complete and downstream packages can bind to a stable name from day one.
 */

/** Marker export so the module is non-empty and importable while unimplemented. */
export const PACKAGE = '@malharlakdawala/flowproof-mock';
export const STATUS = 'planned:Phase-3' as const;
