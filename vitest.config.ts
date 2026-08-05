import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/*.{test,spec}.ts'],
    environment: 'node',
    /**
     * The integration suites (`runner/local.test.ts`, `runner/contract.test.ts`)
     * each spawn a real n8n, and a spawned n8n binds its Task Broker to a fixed
     * port (5679) and shares one SQLite database via N8N_USER_FOLDER. Two of them
     * at once collide, and the loser exits 0 having written no payload — which
     * surfaces as `ExtractError: No JSON object found in n8n output`, a confusing
     * way to say "another n8n held the port".
     *
     * Only the E2E runs are affected, so only they give up file parallelism; the
     * default unit run stays parallel and fast.
     */
    fileParallelism: process.env.FLOWPROOF_E2E !== '1',
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['packages/*/src/**/*.{test,spec}.ts', 'packages/*/src/index.ts'],
      /**
       * Set to what the suite actually covers today (measured: 78.75 stmts,
       * 79.76 branches, 85.71 funcs), so the gate is a ratchet rather than an
       * aspiration nobody can merge past. Raise these as coverage rises;
       * never lower them to make a red build green.
       */
      thresholds: {
        statements: 78,
        branches: 79,
        functions: 85,
        lines: 78,
      },
    },
  },
});
