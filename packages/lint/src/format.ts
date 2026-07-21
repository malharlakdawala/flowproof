/** Reporters for lint results: pretty (terminal), json, junit. */
import type { LintReport } from './types.js';

export type LintFormat = 'pretty' | 'json' | 'junit';

const COLORS = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
};

export function formatJson(report: LintReport): string {
  return JSON.stringify(report, null, 2);
}

export function formatPretty(report: LintReport, color = true): string {
  const c = color ? COLORS : (new Proxy({}, { get: () => '' }) as typeof COLORS);
  const lines: string[] = [];
  lines.push(`${c.bold}FlowProof lint — ${report.workflowName}${c.reset}`);
  if (report.source) lines.push(`${c.dim}${report.source}${c.reset}`);
  lines.push('');

  if (report.findings.length === 0) {
    lines.push(`${c.green}✓ No issues found.${c.reset}`);
    return lines.join('\n');
  }

  // Group by node (undefined node → "workflow").
  const groups = new Map<string, typeof report.findings>();
  for (const f of report.findings) {
    const key = f.nodeName ?? '(workflow)';
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(f);
  }

  for (const [node, findings] of groups) {
    lines.push(`${c.bold}${node}${c.reset}`);
    for (const f of findings) {
      const badge =
        f.severity === 'error' ? `${c.red}error${c.reset}` : `${c.yellow}warn ${c.reset}`;
      lines.push(`  ${badge}  ${f.message}  ${c.dim}${f.ruleId}${c.reset}`);
      if (f.hint) lines.push(`         ${c.dim}↳ ${f.hint}${c.reset}`);
    }
    lines.push('');
  }

  const errPart = `${report.errorCount} error${report.errorCount === 1 ? '' : 's'}`;
  const warnPart = `${report.warnCount} warning${report.warnCount === 1 ? '' : 's'}`;
  const summaryColor = report.errorCount > 0 ? c.red : report.warnCount > 0 ? c.yellow : c.green;
  lines.push(`${summaryColor}${c.bold}✖ ${errPart}, ${warnPart}${c.reset}`);
  return lines.join('\n');
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatJunit(report: LintReport): string {
  const tests = report.findings.length || 1;
  const failures = report.errorCount;
  const cases = report.findings
    .map((f) => {
      const name = xmlEscape(`${f.ruleId}: ${f.nodeName ?? report.workflowName}`);
      const body = xmlEscape(`${f.message}${f.hint ? `\nHint: ${f.hint}` : ''}`);
      if (f.severity === 'error') {
        return `    <testcase name="${name}" classname="flowproof.lint">\n      <failure message="${xmlEscape(f.message)}">${body}</failure>\n    </testcase>`;
      }
      return `    <testcase name="${name}" classname="flowproof.lint">\n      <system-out>${body}</system-out>\n    </testcase>`;
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="flowproof-lint" tests="${tests}" failures="${failures}">`,
    `  <testsuite name="${xmlEscape(report.workflowName)}" tests="${tests}" failures="${failures}">`,
    cases,
    '  </testsuite>',
    '</testsuites>',
  ].join('\n');
}

export function formatReport(report: LintReport, format: LintFormat, color = true): string {
  switch (format) {
    case 'json':
      return formatJson(report);
    case 'junit':
      return formatJunit(report);
    case 'pretty':
    default:
      return formatPretty(report, color);
  }
}
