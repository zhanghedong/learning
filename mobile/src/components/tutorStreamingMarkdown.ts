export type PendingStreamingMath = 'none' | 'inline-math' | 'block-math';

export interface StreamingMarkdownSplit {
  visible: string;
  pending: PendingStreamingMath;
}

const CURRENCY_AFTER_DOLLAR_RE = /^\d+(?:\.\d+)?(?:\s|[，。、！？,.;:元块])/;

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let p = index - 1; p >= 0 && text[p] === '\\'; p--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function findUnescapedPair(text: string, from: number, first: string, second: string): number {
  for (let i = from; i < text.length - 1; i++) {
    if (text[i] === first && text[i + 1] === second && !isEscaped(text, i)) {
      return i;
    }
  }
  return -1;
}

function findLineEnd(text: string, from: number): number {
  const nl = text.indexOf('\n', from);
  return nl === -1 ? text.length : nl;
}

/**
 * Splits a streaming markdown reply at the start of any unclosed LaTeX delimiter
 * so half-streamed formulas are held back until their closing delimiter arrives.
 * Non-streaming callers should bypass this and render the full text directly.
 */
export function splitStreamingMarkdown(raw: string): StreamingMarkdownSplit {
  if (!raw) return { visible: '', pending: 'none' };

  const n = raw.length;
  let i = 0;

  while (i < n) {
    // 1. Fenced code blocks at the start of a line (``` or ~~~) ignore math delimiters.
    if (i === 0 || raw[i - 1] === '\n') {
      let lead = i;
      while (lead < n && lead - i < 3 && raw[lead] === ' ') lead++;
      const ch = raw[lead];
      if (ch === '`' || ch === '~') {
        let fenceEnd = lead;
        while (fenceEnd < n && raw[fenceEnd] === ch) fenceEnd++;
        const fenceLen = fenceEnd - lead;
        if (fenceLen >= 3) {
          let lineStart = findLineEnd(raw, fenceEnd);
          if (lineStart < n) lineStart++;
          let closed = false;
          while (lineStart < n) {
            const lineEnd = findLineEnd(raw, lineStart);
            let closeLead = lineStart;
            while (closeLead < lineEnd && closeLead - lineStart < 3 && raw[closeLead] === ' ') {
              closeLead++;
            }
            let closeEnd = closeLead;
            while (closeEnd < lineEnd && raw[closeEnd] === ch) closeEnd++;
            if (closeEnd - closeLead >= fenceLen) {
              let trailing = closeEnd;
              while (trailing < lineEnd && (raw[trailing] === ' ' || raw[trailing] === '\t' || raw[trailing] === '\r')) {
                trailing++;
              }
              if (trailing === lineEnd) {
                i = lineEnd < n ? lineEnd + 1 : n;
                closed = true;
                break;
              }
            }
            lineStart = lineEnd < n ? lineEnd + 1 : n;
          }
          if (!closed) {
            // Unclosed fenced code block: let markdown render it without triggering math gating.
            return { visible: raw, pending: 'none' };
          }
          continue;
        }
      }
    }

    const ch = raw[i];

    // 2. Inline code spans (`...`) ignore math delimiters.
    if (ch === '`') {
      let tickEnd = i;
      while (tickEnd < n && raw[tickEnd] === '`') tickEnd++;
      const tickLen = tickEnd - i;
      const lineEnd = findLineEnd(raw, tickEnd);
      let j = tickEnd;
      let closed = false;
      while (j < lineEnd) {
        if (raw[j] === '`') {
          let closeEnd = j;
          while (closeEnd < lineEnd && raw[closeEnd] === '`') closeEnd++;
          if (closeEnd - j === tickLen) {
            i = closeEnd;
            closed = true;
            break;
          }
          j = closeEnd;
          continue;
        }
        j++;
      }
      if (!closed) {
        if (lineEnd === n) {
          return { visible: raw, pending: 'none' };
        }
        i = tickEnd;
      }
      continue;
    }

    // 3. Backslash escapes & \(...\) / \[...\] math delimiters.
    if (ch === '\\') {
      if (i === n - 1) {
        // Lone trailing backslash might be the first byte of \( or \[.
        return { visible: raw.slice(0, i), pending: 'none' };
      }
      const next = raw[i + 1];
      if (next === '(') {
        const closeIdx = findUnescapedPair(raw, i + 2, '\\', ')');
        if (closeIdx === -1) {
          return { visible: raw.slice(0, i), pending: 'inline-math' };
        }
        i = closeIdx + 2;
        continue;
      }
      if (next === '[') {
        const closeIdx = findUnescapedPair(raw, i + 2, '\\', ']');
        if (closeIdx === -1) {
          return { visible: raw.slice(0, i), pending: 'block-math' };
        }
        i = closeIdx + 2;
        continue;
      }
      i += 2;
      continue;
    }

    // 4. Dollar math delimiters: $$...$$ and $...$.
    if (ch === '$') {
      if (i + 1 < n && raw[i + 1] === '$') {
        const closeIdx = findUnescapedPair(raw, i + 2, '$', '$');
        if (closeIdx === -1) {
          return { visible: raw.slice(0, i), pending: 'block-math' };
        }
        i = closeIdx + 2;
        continue;
      }

      const lineEnd = findLineEnd(raw, i + 1);
      let closeIdx = -1;
      for (let j = i + 1; j < lineEnd; j++) {
        if (raw[j] === '$' && !isEscaped(raw, j)) {
          if (j > i + 1) {
            closeIdx = j;
          }
          break;
        }
      }

      if (closeIdx !== -1) {
        i = closeIdx + 1;
        continue;
      }

      // Inline $...$ never spans newlines; if a newline follows, treat as literal text.
      if (lineEnd < n) {
        i += 1;
        continue;
      }

      const tail = raw.slice(i + 1);
      if (CURRENCY_AFTER_DOLLAR_RE.test(tail)) {
        i += 1;
        continue;
      }

      // A lone `$` at the start of the final line may become `$$` on the next token;
      // hold it silently for one chunk to avoid inline -> block placeholder flicker.
      if (tail.length === 0) {
        let lineStart = i;
        while (lineStart > 0 && raw[lineStart - 1] !== '\n') lineStart--;
        if (raw.slice(lineStart, i).trim().length === 0) {
          return { visible: raw.slice(0, i), pending: 'none' };
        }
      }

      return { visible: raw.slice(0, i), pending: 'inline-math' };
    }

    i++;
  }

  return { visible: raw, pending: 'none' };
}
