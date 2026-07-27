/**
 * Pulling the JSON payload out of `n8n execute --rawOutput`.
 *
 * The flag is documented as emitting "only JSON data without additional text".
 * It does not. Startup logging is written to stdout ahead of the payload:
 *
 *     n8n Task Broker ready on 127.0.0.1, port 5679
 *     Failed to start Python task runner in internal mode. …
 *     [license SDK] Skipping renewal on init: …
 *     ====================================
 *     { "data": { … }
 *
 * and on a failed run a stack trace plus a trailing human-readable line follow
 * the payload — so neither `JSON.parse(stdout)` nor "trim from the last ====="
 * works. Setting N8N_DIAGNOSTICS_ENABLED / N8N_VERSION_NOTIFICATIONS_ENABLED
 * does not silence these, and future n8n versions will add more, so we locate
 * the object structurally instead of pattern-matching the noise.
 *
 * Real captures of both shapes live in `examples/traces/*.raw.txt`.
 */

export class ExtractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExtractError';
  }
}

/**
 * Find the first balanced top-level JSON object in `stdout` and return its text.
 *
 * Brace matching is string-aware: braces inside string literals (an error
 * message containing `}`, say) must not affect the depth count, and escaped
 * quotes must not end a string early.
 */
export function extractJsonBlock(stdout: string): string {
  const start = findObjectStart(stdout);
  if (start < 0) {
    throw new ExtractError(
      'No JSON object found in n8n output. The execution probably failed before ' +
        'producing a result — check stderr.',
    );
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < stdout.length; i++) {
    const ch = stdout[i];

    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return stdout.slice(start, i + 1);
    }
  }

  throw new ExtractError(
    'n8n output contained an unterminated JSON object — the process was likely ' +
      'killed mid-write.',
  );
}

/**
 * Locate the payload's opening brace.
 *
 * A line that is exactly `{` is the payload; a bare `{` elsewhere on a line is
 * more likely to be log noise (a serialized object in a log message). Falling
 * back to the first `{` anywhere keeps this working if n8n changes its
 * formatting.
 */
function findObjectStart(stdout: string): number {
  const lineStart = stdout.search(/^\{\s*$/m);
  if (lineStart >= 0) return lineStart;
  return stdout.indexOf('{');
}

/** Extract and parse in one step. */
export function parseJsonBlock(stdout: string): unknown {
  const text = extractJsonBlock(stdout);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ExtractError(
      `Found a JSON block in n8n output but could not parse it: ${(err as Error).message}`,
    );
  }
}
