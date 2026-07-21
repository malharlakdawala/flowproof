/**
 * Lint engine. Runs a rule set against a WorkflowModel, applying per-rule
 * severity overrides from config. Disabled ("off") rules are skipped.
 */
import { defaultRegistry, type WorkflowModel } from '@malharlakdawala/flowproof-core';
import type { LintConfig, LintFinding, LintReport, LintRule, Severity } from './types.js';
import { builtinRules } from './rules.js';

export interface LintOptions extends LintConfig {
  source?: string;
  rules_all?: LintRule[];
}

function effectiveSeverity(rule: LintRule, config: LintConfig): Severity {
  return config.rules?.[rule.id] ?? rule.defaultSeverity;
}

export function lintWorkflow(model: WorkflowModel, options: LintOptions = {}): LintReport {
  const rules = options.rules_all ?? [...builtinRules, ...(options.rules_extra ?? [])];
  const ctx = { registry: defaultRegistry };
  const findings: LintFinding[] = [];

  for (const rule of rules) {
    const severity = effectiveSeverity(rule, options);
    if (severity === 'off') continue;
    let ruleFindings;
    try {
      ruleFindings = rule.check(model, ctx);
    } catch (err) {
      findings.push({
        ruleId: rule.id,
        severity: 'warn',
        message: `Lint rule "${rule.id}" threw and was skipped: ${(err as Error).message}`,
      });
      continue;
    }
    for (const f of ruleFindings) {
      findings.push({ ...f, ruleId: rule.id, severity });
    }
  }

  // Stable ordering: errors first, then by rule id, then node name.
  findings.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1;
    if (a.ruleId !== b.ruleId) return a.ruleId.localeCompare(b.ruleId);
    return (a.nodeName ?? '').localeCompare(b.nodeName ?? '');
  });

  return {
    source: options.source,
    workflowName: model.name,
    findings,
    errorCount: findings.filter((f) => f.severity === 'error').length,
    warnCount: findings.filter((f) => f.severity === 'warn').length,
  };
}
