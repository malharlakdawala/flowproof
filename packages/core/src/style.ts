/**
 * The one terminal styling layer in the repo.
 *
 * Lifted out of `packages/lint/src/format.ts` (its private `COLORS` plus the
 * empty-string Proxy it used for `--no-color`) so lint and the coverage
 * scorecard render from the same palette instead of two lookalike copies.
 *
 * It lives in `core` for want of a better shared home: `core` is the only
 * package both lint and assert already depend on. `report` would read as the
 * natural owner, but `report` depends on `assert`, so styling there would be a
 * cycle. Nothing else in core imports this — it is deliberately inert data.
 */

export interface Palette {
  reset: string;
  red: string;
  yellow: string;
  green: string;
  dim: string;
  bold: string;
}

/** Raw escape codes. Identical values to lint's former private `COLORS`. */
export const ANSI: Palette = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
};

/** Every key reads as `''`, so `${c.red}x${c.reset}` collapses to `x`. */
const PLAIN = new Proxy({}, { get: () => '' }) as Palette;

/**
 * The palette to interpolate with. `palette(false)` returns empty strings for
 * every key, so a renderer writes `${c.red}…${c.reset}` unconditionally and
 * `--no-color` needs no branching at the call site.
 *
 * Callers pass the flag in; nothing here consults `process.stdout.isTTY` or the
 * environment, because the CLI already resolves that once
 * (`values.color && Boolean(process.stdout.isTTY)`).
 */
export function palette(color: boolean): Palette {
  return color ? ANSI : PLAIN;
}
