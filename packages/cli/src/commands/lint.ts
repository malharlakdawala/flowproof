/** `flowproof lint <source>` */
import { writeFile } from 'node:fs/promises';
import { lintWorkflow, formatReport, type LintFormat } from '@malharlakdawala/flowproof-lint';
import { loadConfig } from '../config.js';
import { resolveSource, loadModel, describeSource, type SourceArgs } from '../source.js';

export interface LintCommandArgs extends SourceArgs {
  format: LintFormat;
  config?: string;
  color: boolean;
  out?: string;
}

/** Returns a process exit code (0 = clean/warnings only, 1 = error findings, 2 = usage/IO error). */
export async function runLintCommand(args: LintCommandArgs): Promise<number> {
  let config;
  try {
    config = await loadConfig(args.config);
  } catch (err) {
    process.stderr.write(`flowproof: ${(err as Error).message}\n`);
    return 2;
  }

  let model;
  let source;
  try {
    source = resolveSource(args, config);
    model = await loadModel(source);
  } catch (err) {
    process.stderr.write(`flowproof: ${(err as Error).message}\n`);
    return 2;
  }

  const report = lintWorkflow(model, {
    rules: config.lint?.rules,
    source: describeSource(source),
  });

  const output = formatReport(report, args.format, args.color);
  if (args.out) {
    await writeFile(args.out, output, 'utf8');
    process.stderr.write(
      `flowproof: wrote ${args.format} report to ${args.out} (${report.errorCount} errors, ${report.warnCount} warnings)\n`,
    );
  } else {
    process.stdout.write(output + '\n');
  }

  return report.errorCount > 0 ? 1 : 0;
}
