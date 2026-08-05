/**
 * Refuse to publish a package whose dependencies cannot be installed.
 *
 * `pnpm publish` skips `private: true` packages and rewrites `workspace:*` to a
 * real version range. Those two behaviours combine badly: a published package
 * may declare a dependency on a workspace sibling that was never published, and
 * nothing in the build, the type check or the test suite notices. The failure
 * surfaces only for whoever runs `npm install` — which is the worst place to
 * find out.
 *
 * That very nearly shipped: `mock` and `runner` were private while `cli`
 * depended on both, so `npm i -g @malharlakdawala/flowproof-cli` would have
 * failed to resolve. This is the cheap static check that catches the class.
 *
 * Also verifies every publishable package agrees on one version, since a
 * rewritten `workspace:*` range points at the sibling's version at pack time.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const dir = join(root, 'packages');

const pkgs = readdirSync(dir).map((d) => JSON.parse(readFileSync(join(dir, d, 'package.json'), 'utf8')));

const publishable = new Set(pkgs.filter((p) => !p.private).map((p) => p.name));
const problems = [];

for (const p of pkgs) {
  if (p.private) continue;
  for (const dep of Object.keys(p.dependencies ?? {})) {
    // Only workspace siblings are our problem; third-party deps come from npm.
    if (!pkgs.some((q) => q.name === dep)) continue;
    if (!publishable.has(dep)) {
      problems.push(
        `${p.name} is published but depends on ${dep}, which is private. ` +
          `Installing ${p.name} would fail to resolve it.`,
      );
    }
  }
}

const versions = new Set(pkgs.filter((p) => !p.private).map((p) => p.version));
if (versions.size > 1) {
  problems.push(
    `publishable packages disagree on version (${[...versions].join(', ')}); ` +
      'a rewritten workspace:* range would point at the wrong one.',
  );
}

if (problems.length > 0) {
  process.stderr.write('check-publishable: refusing to publish\n');
  for (const p of problems) process.stderr.write(`  - ${p}\n`);
  process.exit(1);
}

process.stdout.write(
  `check-publishable: ${publishable.size} packages, all dependencies resolvable, ` +
    `version ${[...versions][0]}\n`,
);
