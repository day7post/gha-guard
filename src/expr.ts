export interface ExprSpan {
  raw: string;
  inner: string;
  offset: number;
  unclosed: boolean;
  empty: boolean;
  contexts: ContextRef[];
}

export interface ContextRef {
  root: string;
  path: string;
}

const KNOWN_ROOTS = new Set([
  'github',
  'env',
  'vars',
  'job',
  'jobs',
  'steps',
  'runner',
  'secrets',
  'strategy',
  'matrix',
  'needs',
  'inputs',
]);

// Untrusted github.event.* paths that allow script injection in run: blocks
const UNTRUSTED_EVENT_PREFIXES = [
  'github.event.issue.title',
  'github.event.issue.body',
  'github.event.pull_request.title',
  'github.event.pull_request.body',
  'github.event.pull_request.head.ref',
  'github.event.pull_request.head.label',
  'github.event.comment.body',
  'github.event.review.body',
  'github.event.review_comment.body',
  'github.event.discussion.title',
  'github.event.discussion.body',
  'github.event.pages.',
  'github.event.commits.',
  'github.event.head_commit.message',
  'github.event.head_commit.author.',
  'github.head_ref',
];

export function isUntrustedContextPath(path: string): boolean {
  for (let i = 0; i < UNTRUSTED_EVENT_PREFIXES.length; i++) {
    const prefix = UNTRUSTED_EVENT_PREFIXES[i];
    if (path === prefix || path.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

function isIdentStart(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95;
}

function isIdentPart(ch: number): boolean {
  return (
    isIdentStart(ch) ||
    (ch >= 48 && ch <= 57) ||
    ch === 45 || // '-'
    ch === 46 || // '.'
    ch === 42    // '*'
  );
}

/**
 * Single-pass O(N) character-level scanner for GitHub Actions `${{ ... }}` expressions.
 * Skips single-quoted string literals (including `''` escapes) so quoted text never
 * triggers false-positive context references or premature `}}` closing.
 */
export function scanExpressions(input: string): ExprSpan[] {
  const spans: ExprSpan[] = [];
  const len = input.length;
  let i = 0;

  while (i < len) {
    const start = input.indexOf('${{', i);
    if (start === -1) break;

    let j = start + 3;
    let inString = false;
    let closed = false;
    const contexts: ContextRef[] = [];

    while (j < len) {
      const ch = input.charCodeAt(j);

      if (inString) {
        if (ch === 39) {
          // '\'' — check escaped ''
          if (j + 1 < len && input.charCodeAt(j + 1) === 39) {
            j += 2;
            continue;
          }
          inString = false;
        }
        j++;
        continue;
      }

      if (ch === 39) {
        inString = true;
        j++;
        continue;
      }

      if (ch === 125 && j + 1 < len && input.charCodeAt(j + 1) === 125) {
        // '}}'
        closed = true;
        break;
      }

      if (isIdentStart(ch)) {
        const identStart = j;
        j++;
        while (j < len && isIdentPart(input.charCodeAt(j))) {
          j++;
        }
        // Skip function calls like contains(...), format(...)
        let k = j;
        while (k < len && input.charCodeAt(k) === 32) k++;
        if (k < len && input.charCodeAt(k) === 40) {
          continue;
        }
        const full = input.slice(identStart, j);
        const dotIdx = full.indexOf('.');
        const root = dotIdx === -1 ? full : full.slice(0, dotIdx);
        if (KNOWN_ROOTS.has(root)) {
          contexts.push({ root, path: full });
        }
        continue;
      }

      j++;
    }

    if (!closed) {
      spans.push({
        raw: input.slice(start),
        inner: input.slice(start + 3).trim(),
        offset: start,
        unclosed: true,
        empty: false,
        contexts,
      });
      break;
    }

    const inner = input.slice(start + 3, j).trim();
    spans.push({
      raw: input.slice(start, j + 2),
      inner,
      offset: start,
      unclosed: false,
      empty: inner.length === 0,
      contexts,
    });
    i = j + 2;
  }

  return spans;
}
