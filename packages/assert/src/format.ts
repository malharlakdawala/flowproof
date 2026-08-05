/**
 * Reporters for a coverage scorecard: pretty (terminal) and json.
 *
 * Signatures, argument order and defaults deliberately mirror
 * `packages/lint/src/format.ts`, and the palette is core's shared one rather
 * than a second styling layer — a scorecard and a lint report should look like
 * they came from the same tool. JUnit and HTML are the report package's job
 * (Phase 4), which is why {@link ScorecardFormat} has only two members: this
 * file consumes the {@link Scorecard} data model and adds nothing to it.
 *
 * One layout rule carries the feature's whole point: an uncovered branch and an
 * unreachable one never share a badge or a block. A test gap gets a yellow `✗`
 * in its fork's block; a branch nothing can reach is pulled out into a red block
 * of its own, headed with what it actually means.
 */
import { palette, type Palette } from '@malharlakdawala/flowproof-core';
import type { BranchScore, Scorecard } from './types.js';

export type ScorecardFormat = 'pretty' | 'json';

/** Column the per-fork `n/m` ratio is pushed out to. */
const RATIO_COLUMN = 48;
/** Width the branch label is padded to, so the detail column lines up. */
const LABEL_WIDTH = 14;

export function formatJson(card: Scorecard): string {
  return JSON.stringify(card, null, 2);
}

export function formatPretty(card: Scorecard, color = true): string {
  const c = palette(color);
  const lines: string[] = [];
  lines.push(`${c.bold}FlowProof coverage — ${card.workflowName}${c.reset}`);
  if (card.source) lines.push(`${c.dim}${card.source}${c.reset}`);
  lines.push('');

  const failed = card.scenarios.filter((s) => s.status === 'error');
  if (failed.length > 0) {
    // A run that blew up is not a coverage gap, and must not be read as one.
    lines.push(`${c.bold}Scenario failures${c.reset}`);
    for (const s of failed) {
      lines.push(`  ${c.red}error${c.reset}  ${s.name}: ${s.error ?? 'run failed'}`);
    }
    lines.push('');
  }

  // A fork-free workflow is not automatically a pass — the *node* gate can still
  // fail. Returning here printed an unconditional green ✓ while the command
  // exited 1, with nothing anywhere saying why, which in CI logs actively
  // misdirects. Note the absence of branches and fall through to the summary,
  // which consults `card.passed` and prints `card.failures`.
  const noBranches = card.branchCounts.total === 0;
  if (noBranches) {
    lines.push(`${c.dim}No branches to cover.${c.reset}`);
    lines.push('');
  }

  for (const fork of card.forks) {
    const shown = fork.branches.filter((b) => b.status !== 'unreachable');
    if (shown.length === 0) continue;
    lines.push(forkHeader(`${fork.nodeName} (${fork.kind})`, fork.counts, c));
    for (const branch of shown) lines.push(...branchLines(branch, c));
    lines.push('');
  }

  const unreachable = card.forks.flatMap((f) =>
    f.branches.filter((b) => b.status === 'unreachable'),
  );
  if (unreachable.length > 0) {
    lines.push(
      `${c.red}${c.bold}Unreachable — nothing can reach these; likely a workflow bug${c.reset}`,
    );
    for (const branch of unreachable) {
      const where = `${branch.nodeName} ${branch.label}`.padEnd(28);
      lines.push(`  ${c.red}⚠${c.reset} ${where} ${branch.reason?.message ?? ''}`);
      if (branch.reason?.hint) lines.push(`         ${c.dim}↳ ${branch.reason.hint}${c.reset}`);
    }
    lines.push('');
  }

  const counts = card.branchCounts;
  const summaryColor = card.passed ? c.green : c.red;
  const parts: string[] = [];
  if (noBranches) {
    // No ratio to quote: `0/0` and its percentage say nothing.
    parts.push('no branches to cover');
  } else {
    parts.push(`${counts.covered}/${counts.coverable} branches covered (${counts.percent}%)`);
    if (counts.uncovered > 0) parts.push(`${counts.uncovered} uncovered`);
    if (counts.unreachable > 0) parts.push(`${counts.unreachable} unreachable`);
    if (counts.excluded > 0) parts.push(`${counts.excluded} excluded`);
  }

  if (card.nodeCounts.total > 0) {
    lines.push(
      `${c.dim}nodes: ${card.nodeCounts.ran}/${card.nodeCounts.total} executed (${card.nodeCounts.percent}%)${c.reset}`,
    );
  }
  lines.push(`${summaryColor}${c.bold}${card.passed ? '✓' : '✖'} ${parts.join(', ')}${c.reset}`);
  for (const f of card.failures) {
    const badge = f.severity === 'error' ? `${c.red}error${c.reset}` : `${c.yellow}warn ${c.reset}`;
    lines.push(`  ${badge}  ${f.message}`);
    if (f.hint) lines.push(`         ${c.dim}↳ ${f.hint}${c.reset}`);
  }
  return lines.join('\n');
}

export function formatScorecard(card: Scorecard, format: ScorecardFormat, color = true): string {
  switch (format) {
    case 'json':
      return formatJson(card);
    case 'pretty':
    default:
      return formatPretty(card, color);
  }
}

/** `Is Active (if)` on the left, `1/2` pushed out to a fixed column. */
function forkHeader(
  title: string,
  counts: { covered: number; coverable: number },
  c: Palette,
): string {
  const ratio = `${counts.covered}/${counts.coverable}`;
  const gap = ' '.repeat(Math.max(2, RATIO_COLUMN - title.length - ratio.length));
  return `${c.bold}${title}${c.reset}${gap}${c.dim}${ratio}${c.reset}`;
}

function branchLines(branch: BranchScore, c: Palette): string[] {
  const lines: string[] = [];
  // #13 draws a hard line between a branch read straight off the trace and one
  // deduced by arithmetic (filter drops, loop cardinality). That distinction
  // survives core *and* the scorecard model, so it has to survive the render
  // too: an inferred ✓ is a weaker claim than an observed one and must not look
  // identical to it. The word carries it as well as the colour, so --no-color
  // loses nothing.
  const inferred = branch.status === 'covered' && branch.evidence === 'inferred';
  const badge =
    branch.status === 'covered'
      ? `${inferred ? c.yellow : c.green}✓${c.reset}`
      : branch.status === 'excluded'
        ? `${c.dim}–${c.reset}`
        : `${c.yellow}✗${c.reset}`;

  const trailer: string[] = [];
  if (inferred) trailer.push('inferred');
  if (branch.status === 'covered') {
    if (branch.coveredBy.length > 0) trailer.push(branch.coveredBy.join(', '));
    if (branch.detail) trailer.push(branch.detail);
  } else if (branch.detail) {
    trailer.push(branch.detail);
  }
  if (branch.deadEnd === true) trailer.push('dead end: nothing is wired to this output');

  const text =
    branch.status === 'covered' ? (branch.condition ?? '') : (branch.reason?.message ?? '');
  let line = `  ${badge} ${branch.label.padEnd(LABEL_WIDTH)}`;
  if (text) line += ` ${text}`;
  if (trailer.length > 0) line += ` ${c.dim}(${trailer.join('; ')})${c.reset}`;
  lines.push(line);
  if (branch.status !== 'covered' && branch.condition) {
    lines.push(`         ${c.dim}when: ${branch.condition}${c.reset}`);
  }
  if (branch.reason?.hint) lines.push(`         ${c.dim}↳ ${branch.reason.hint}${c.reset}`);
  return lines;
}
