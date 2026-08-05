/**
 * FlowProof config loading. v0.1 supports flowproof.config.{json,js,mjs,cjs}.
 * TypeScript and YAML config are on the roadmap.
 */
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import type { Severity } from '@malharlakdawala/flowproof-lint';
import type { CoverageConfig } from '@malharlakdawala/flowproof-assert';

export interface FlowProofConfig {
  source?:
    | { kind: 'file'; path: string }
    | { kind: 'instance'; baseUrl: string; apiKey: string; workflowId: string };
  lint?: { rules?: Record<string, Severity> };
  /** Thresholds for `flowproof coverage`, e.g. `{ branches: 80 }`. */
  coverage?: CoverageConfig;
  report?: { formats?: string[]; junitPath?: string };
}

const CANDIDATES = [
  'flowproof.config.json',
  'flowproof.config.js',
  'flowproof.config.mjs',
  'flowproof.config.cjs',
];

export async function loadConfig(explicitPath?: string): Promise<FlowProofConfig> {
  let file: string | undefined = explicitPath ? resolve(explicitPath) : undefined;
  if (!file) {
    for (const c of CANDIDATES) {
      const abs = resolve(process.cwd(), c);
      if (existsSync(abs)) {
        file = abs;
        break;
      }
    }
  }
  if (!file) return {};
  if (!existsSync(file)) {
    throw new Error(`Config file not found: ${file}`);
  }

  if (file.endsWith('.json')) {
    return JSON.parse(await readFile(file, 'utf8')) as FlowProofConfig;
  }
  const mod = (await import(pathToFileURL(file).href)) as {
    default?: FlowProofConfig;
  } & FlowProofConfig;
  return (mod.default ?? mod) as FlowProofConfig;
}
