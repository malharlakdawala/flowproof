import type { WorkflowModel, NodeBehaviorRegistry } from '@malharlakdawala/flowproof-core';

export type Severity = 'error' | 'warn' | 'off';
export type FiredSeverity = 'error' | 'warn';

/** What a rule emits. The engine stamps `ruleId` and effective `severity`. */
export interface RuleFinding {
  nodeName?: string;
  message: string;
  /** How to fix it. */
  hint?: string;
}

export interface LintFinding extends RuleFinding {
  ruleId: string;
  severity: FiredSeverity;
}

export interface LintContext {
  registry: NodeBehaviorRegistry;
}

export interface LintRule {
  /** e.g. "no-unhandled-io" */
  id: string;
  description: string;
  defaultSeverity: Severity;
  check(model: WorkflowModel, ctx: LintContext): RuleFinding[];
}

export interface LintConfig {
  /** Per-rule severity overrides. Set to "off" to disable. */
  rules?: Record<string, Severity>;
  /** Replace or extend the built-in rule set. */
  rules_extra?: LintRule[];
}

export interface LintReport {
  source?: string;
  workflowName: string;
  findings: LintFinding[];
  errorCount: number;
  warnCount: number;
}
