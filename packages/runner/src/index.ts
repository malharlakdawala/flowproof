/**
 * @malharlakdawala/flowproof-runner
 *
 * Runs scenarios safely and deterministically. DockerRunner spins a throwaway n8n container and uses `n8n execute`; CloudRunner triggers + polls a live instance.
 *
 * STATUS: planned for Phase 3 (see the roadmap in the repo README).
 * This package is an intentional skeleton so the monorepo dependency graph is
 * complete and downstream packages can bind to a stable name from day one.
 */

/** Marker export so the module is non-empty and importable while unimplemented. */
export const PACKAGE = '@malharlakdawala/flowproof-runner';
export const STATUS = 'planned:Phase-3' as const;
