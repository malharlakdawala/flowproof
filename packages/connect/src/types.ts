import type { WorkflowModel } from '@malharlakdawala/flowproof-core';

/** Where a workflow comes from (spec §6.2). */
export type WorkflowSource =
  | { kind: 'file'; path?: string; json?: string | object }
  | { kind: 'instance'; baseUrl: string; apiKey: string; workflowId: string };

export interface Connector {
  load(source: WorkflowSource): Promise<WorkflowModel>;
}

export class ConnectError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'ConnectError';
  }
}

export class AuthError extends ConnectError {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}
