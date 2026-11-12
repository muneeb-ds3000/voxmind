/**
 * Lightweight word- and line-level diff utility for version comparison and
 * inline AI rewrite previews. No external runtime dependencies required.
 */

export interface DiffOp {
  type: 'equal' | 'added' | 'removed';
  value: string;
}

export interface TextDiffResult {
  ops: DiffOp[];
  addedWords: number;
  removedWords: number;
  changed: boolean;
}

function tokenizeWordsAndSpaces(text: string): string[] {
  if (!text) return [];
  return text.match(/\S+|\s+/g) ?? [];
}

function isWordToken(token: string): boolean {
  return /\S/.test(token);
}

function computeLcsOps(a: string[], b: string[]): DiffOp[] {
  const m = a.length;
  const n = b.length;
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        row[j] = nextRow[j + 1] + 1;
      } else {
        row[j] = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
      }
    }
  }

  const raw: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      raw.push({ type: 'equal', value: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ type: 'removed', value: a[i] });
      i += 1;
    } else {
      raw.push({ type: 'added', value: b[j] });
      j += 1;
    }
  }
  while (i < m) {
    raw.push({ type: 'removed', value: a[i] });
    i += 1;
  }
  while (j < n) {
    raw.push({ type: 'added', value: b[j] });
    j += 1;
  }

  return coalesceOps(raw);
}

function coalesceOps(raw: DiffOp[]): DiffOp[] {
  const out: DiffOp[] = [];
  for (const item of raw) {
    if (!item.value) continue;
    const prev = out[out.length - 1];
    if (prev && prev.type === item.type) {
      prev.value += item.value;
    } else {
      out.push({ ...item });
    }
  }
  return out;
}

/**
 * Compute an inline word diff (or line-fallback diff for very large documents)
 * between ``before`` and ``after``.
 */
export function computeTextDiff(before: string, after: string): TextDiffResult {
  const aText = before ?? '';
  const bText = after ?? '';
  if (aText === bText) {
    return {
      ops: aText ? [{ type: 'equal', value: aText }] : [],
      addedWords: 0,
      removedWords: 0,
      changed: false,
    };
  }

  const aTokens = tokenizeWordsAndSpaces(aText);
  const bTokens = tokenizeWordsAndSpaces(bText);

  // Use line-level LCS first if combined token matrix would exceed ~900k cells
  let ops: DiffOp[];
  if (aTokens.length * bTokens.length > 900_000) {
    const aLines = aText.split('\n').map((l, idx, arr) => (idx < arr.length - 1 ? `${l}\n` : l));
    const bLines = bText.split('\n').map((l, idx, arr) => (idx < arr.length - 1 ? `${l}\n` : l));
    if (aLines.length * bLines.length <= 900_000) {
      ops = computeLcsOps(aLines, bLines);
    } else {
      ops = coalesceOps([
        { type: 'removed', value: aText },
        { type: 'added', value: bText },
      ]);
    }
  } else {
    ops = computeLcsOps(aTokens, bTokens);
  }

  let addedWords = 0;
  let removedWords = 0;
  for (const op of ops) {
    if (op.type === 'added') {
      addedWords += tokenizeWordsAndSpaces(op.value).filter(isWordToken).length;
    } else if (op.type === 'removed') {
      removedWords += tokenizeWordsAndSpaces(op.value).filter(isWordToken).length;
    }
  }

  return {
    ops,
    addedWords,
    removedWords,
    changed: addedWords > 0 || removedWords > 0 || aText !== bText,
  };
}
