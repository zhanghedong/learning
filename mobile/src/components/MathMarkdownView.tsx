import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import { type ThemeColors } from '../theme/tokens';
import { KATEX_CSS, KATEX_JS } from './katexOfflineAssets';
import { splitStreamingMarkdown, type PendingStreamingMath } from './tutorStreamingMarkdown';

const SafeWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.RefObject<WebView | null> }
>;

interface MathMarkdownViewProps {
  content: string;
  theme: ThemeColors;
  streaming?: boolean;
  layoutWidth: number;
  heightCache: MathMarkdownHeightCache;
  htmlCache?: MathMarkdownHtmlCache;
  onLayoutReady?: () => void;
  onPreviewImage?: (url: string) => void;
}

export type MathMarkdownHeightCache = Map<string, { width: number; height: number }>;
export type MathMarkdownHtmlCache = Map<string, string>;
const MAX_CACHED_HEIGHTS = 400;
const MAX_CACHED_HTML = 200;

function setLruEntry<V>(cache: Map<string, V>, key: string, value: V, maxSize: number) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > maxSize) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
}

const RICH_MARKER_RE = /(\$\$|\\\[|\\\(|(?<!\\)\$[^$\n]+?\$|\*\*|```|^ {0,3}~{3,}|`[^`]+`|^#{1,3}\s|^[-*+]\s|^\d+\.\s|^>\s|^\|.+\||!\[[^\]]*\]\(https?:\/\/[^)\s]+\)|^\s*(?:<\?xml[^\n]*\?>\s*)?<svg(?=[\s>/]|$))/im;

export function needsRichMathRendering(text: string): boolean {
  if (!text) return false;
  return RICH_MARKER_RE.test(text);
}

/**
 * Fast pure-JS height estimate used only for cold, uncached rich replies so
 * never-seen-before history items reserve realistic space instead of jumping
 * from a 26px placeholder to 400+px when scrolling up.
 */
export function estimateMathMarkdownHeight(content: string, layoutWidth: number): number {
  if (!content) return 32;
  const effectiveWidth = Math.max(160, layoutWidth || 340);
  const text = content.replace(/\r\n/g, '\n').trim();
  if (!text) return 32;

  let height = 8;
  // Estimate & strip fenced code blocks first.
  const withoutFences = text.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:^ {0,3}\1[ \t]*(?=\n|$)|$)/gim, (_, _fence, code: string) => {
    const lineCount = Math.max(1, code.replace(/\n$/, '').split('\n').length);
    height += 36 + lineCount * 22;
    return '\n';
  });

  // Estimate & strip display math blocks ($$...$$ and \[...\]).
  const withoutDisplayMath = withoutFences
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, tex: string) => {
      const rows = Math.max(1, tex.trim().split(/\\\\|\n/).filter((r) => r.trim()).length);
      height += 38 + rows * 26;
      return '\n';
    })
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, tex: string) => {
      const rows = Math.max(1, tex.trim().split(/\\\\|\n/).filter((r) => r.trim()).length);
      height += 38 + rows * 26;
      return '\n';
    });

  const lines = withoutDisplayMath.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      height += 8;
      continue;
    }
    if (/^#{1,3}\s+/.test(trimmed)) {
      height += 44;
      continue;
    }
    if (trimmed.includes('|') && /^\|?[\s:-]+\|/.test(trimmed)) {
      height += 10;
      continue;
    }
    // Strip markdown symbols & compress inline LaTeX to approximate rendered width.
    const visual = trimmed
      .replace(/\\\(([\s\S]+?)\\\)/g, (_, tex: string) => 'x'.repeat(Math.max(3, Math.ceil(tex.length * 0.55))))
      .replace(/(^|[^\\])\$([^$\n]+?)\$/g, (_, pre: string, tex: string) => pre + 'x'.repeat(Math.max(3, Math.ceil(tex.length * 0.55))))
      .replace(/\*\*|`|^[>\-*+]\s+|^\d+\.\s+/g, '');

    let linePx = 0;
    for (let c = 0; c < visual.length; c++) {
      linePx += visual.charCodeAt(c) > 0x2e80 ? 15.5 : 8.6;
    }
    const wrappedLines = Math.max(1, Math.ceil(linePx / effectiveWidth));
    height += wrappedLines * 26.8 + (/^[-*+]\s+|^\d+\.\s+/.test(trimmed) ? 6 : 4);
  }

  return Math.max(36, Math.ceil(height));
}

function buildHtmlShell(theme: ThemeColors, preRenderedHtml?: string): string {
  const staticCached = Boolean(preRenderedHtml);
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<style>
${KATEX_CSS}
:root {
  --fg: ${theme.textPrimary};
  --muted: ${theme.textSecondary};
  --accent: ${theme.subjectChinese};
  --code-bg: ${theme.bgSurface};
  --table-bg: ${theme.bgSurface};
  --table-alt-bg: ${theme.bgInset};
  --table-head-bg: ${theme.bgSubtle};
  --border: ${theme.border};
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  color: var(--fg);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
  font-size: 15.5px;
  line-height: 1.72;
  word-break: break-word;
  overflow: hidden;
  -webkit-text-size-adjust: 100%;
}
#root {
  display: flow-root;
  width: 100%;
  padding: 2px 0;
}
#root > :first-child { margin-top: 0; }
#root > :last-child { margin-bottom: 0; }
p { margin: 0 0 10px 0; }
h1, h2, h3 {
  margin: 14px 0 6px 0;
  font-weight: 700;
  line-height: 1.4;
}
h1 { font-size: 17.5px; }
h2 { font-size: 16.5px; }
h3 { font-size: 15.5px; }
ul, ol { margin: 4px 0 10px 0; padding-left: 20px; }
li { margin: 4px 0; }
blockquote {
  margin: 8px 0;
  padding: 6px 12px;
  border-left: 3px solid var(--accent);
  color: var(--muted);
  background: var(--code-bg);
  border-radius: 0 8px 8px 0;
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13.5px;
  background: var(--code-bg);
  border: 1px solid var(--border);
  padding: 1px 5px;
  border-radius: 5px;
}
pre {
  margin: 8px 0;
  padding: 10px 12px;
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow-x: auto;
}
pre code {
  background: transparent;
  border: none;
  padding: 0;
}
.table-wrap {
  margin: 10px 0;
  overflow-x: auto;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--table-bg);
}
table {
  width: 100%;
  border-collapse: collapse;
  margin: 0;
  font-size: 13.5px;
}
th, td {
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
  padding: 7px 10px;
  text-align: left;
}
th:last-child, td:last-child {
  border-right: none;
}
tbody tr:last-child td {
  border-bottom: none;
}
th {
  background: var(--table-head-bg);
  font-weight: 600;
}
td {
  background: var(--table-bg);
}
tbody tr:nth-child(even) td {
  background: var(--table-alt-bg);
}
.math-block {
  margin: 8px 0;
  overflow-x: auto;
  overflow-y: hidden;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  text-align: center;
  padding: 2px 0;
}
.math-block::-webkit-scrollbar {
  display: none;
}
.math-pending {
  margin: 8px 0;
  padding: 12px 14px;
  min-height: 52px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  background: var(--code-bg);
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}
.math-inline-pending {
  display: inline-block;
  color: var(--muted);
  padding: 0 2px;
}
.svg-figure {
  margin: 10px 0;
  padding: 10px;
  border-radius: 12px;
  background: var(--code-bg);
  border: 1px solid var(--border);
  overflow: hidden;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.svg-figure img {
  width: 100%;
  height: auto;
  max-height: 360px;
  object-fit: contain;
  display: block;
  margin: 0 auto;
}
.md-image {
  max-width: 100%;
  height: auto;
  max-height: 360px;
  object-fit: contain;
  display: block;
  margin: 10px auto;
  border-radius: 10px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.svg-pending {
  margin: 10px 0;
  padding: 14px 12px;
  border-radius: 12px;
  background: var(--code-bg);
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}
.katex {
  font-family: "STIXGeneral", "Cambria Math", "Times New Roman", Georgia, serif;
  font-size: 1.06em;
}
</style>
${staticCached ? '' : `<script>${KATEX_JS}</script>`}
</head>
<body>
<div id="root">${preRenderedHtml ?? ''}</div>
<script>
(function() {
  var staticCached = ${staticCached ? 'true' : 'false'};
  function escHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  var katexCache = Object.create(null);
  var katexCacheSize = 0;

  function renderMath(tex, displayMode) {
    var trimmed = tex.trim();
    var cacheKey = (displayMode ? 'D:' : 'I:') + trimmed;
    if (katexCache[cacheKey]) return katexCache[cacheKey];
    try {
      if (typeof katex !== 'undefined') {
        var html = katex.renderToString(trimmed, {
          displayMode: displayMode,
          throwOnError: false,
          strict: false
        });
        var wrapped = displayMode ? '<div class="math-block">' + html + '</div>' : html;
        if (katexCacheSize < 200) {
          katexCache[cacheKey] = wrapped;
          katexCacheSize++;
        }
        return wrapped;
      }
    } catch (e) {}
    return displayMode ? '<div class="math-block"><code>' + escHtml(tex) + '</code></div>' : '<code>' + escHtml(tex) + '</code>';
  }

  function renderInline(raw, isStreamingTail) {
    // Protect inline math and inline code first.
    var tokens = [];
    function stash(html) {
      var idx = tokens.length;
      tokens.push(html);
      return '@@TOK' + idx + '@@';
    }

    var s = raw;
    // Inline code
    s = s.replace(/\`([^\`]+)\`/g, function(_, code) {
      return stash('<code>' + escHtml(code) + '</code>');
    });
    // Markdown images ![alt](https://...)
    s = s.replace(/!\\[([^\\]]*)\\]\\((https?:\\/\\/[^\\s)]+)\\)/g, function(_, alt, url) {
      var safeAlt = escHtml(alt || '答疑图片').replace(/"/g, '&quot;');
      var safeUrl = escHtml(url).replace(/"/g, '&quot;');
      return stash('<img class="md-image" alt="' + safeAlt + '" src="' + safeUrl + '">');
    });
    // \\( ... \\)
    s = s.replace(/\\\\\\(([\\s\\S]+?)\\\\\\)/g, function(_, tex) {
      return stash(renderMath(tex, false));
    });
    // $ ... $ (single line, non-empty, avoid currency like $5 alone unless closed)
    s = s.replace(/(^|[^\\\\])\\$([^$\\n]+?)\\$/g, function(_, pre, tex) {
      return pre + stash(renderMath(tex, false));
    });
    if (isStreamingTail) {
      s = s.replace(/\\\\\\([\\s\\S]*$/, function() {
        return stash('<span class="math-inline-pending">…</span>');
      });
      s = s.replace(/(^|[^\\\\])\\$([^$\\n]*)$/, function(match, pre, tail) {
        if (/^\\d+(?:\\.\\d+)?(?:\\s|[，。、！？,.;:元块])/.test(tail)) return match;
        return pre + stash('<span class="math-inline-pending">…</span>');
      });
    }

    s = escHtml(s);
    // Bold & italic
    s = s.replace(/\\*\\*([\\s\\S]+?)\\*\\*/g, '<strong>$1</strong>');
    s = s.replace(/\\*([^\\*\\n]+?)\\*/g, '<em>$1</em>');

    s = s.replace(/@@TOK(\\d+)@@/g, function(_, i) {
      return tokens[Number(i)] || '';
    });
    return s;
  }

  function renderSvg(raw) {
    var source = raw.trim();
    var namespace = 'http://www.w3.org/2000/svg';
    var doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    var svg = doc.documentElement;
    if (svg.localName !== 'svg' || (svg.namespaceURI && svg.namespaceURI !== namespace) ||
        doc.doctype || doc.getElementsByTagName('parsererror').length) {
      return '<pre><code>' + escHtml(raw) + '</code></pre>';
    }
    if (!svg.namespaceURI) {
      source = source.replace(/<svg(?=[\\s>/])/, '<svg xmlns="' + namespace + '"');
    }
    // The browser processes SVG in image mode, which disables scripts and external resources.
    var encoded = encodeURIComponent(source).replace(/'/g, '%27');
    return '<div class="svg-figure"><img alt="答疑示意图" src="data:image/svg+xml,' + encoded + '"></div>';
  }

  function renderMarkdownBlocks(md, streaming, pendingMath) {
    if (!md) {
      if (streaming && pendingMath === 'block-math') {
        return ['<div class="math-pending">公式排版中…</div>'];
      }
      if (streaming && pendingMath === 'inline-math') {
        return ['<p><span class="math-inline-pending">…</span></p>'];
      }
      return [];
    }
    var text = md.replace(/\\r\\n/g, '\\n');

    // Protect fenced code blocks and display math blocks ($$...$$ and \\[...\\])
    var blocks = [];
    function stashBlock(html) {
      var idx = blocks.length;
      blocks.push(html);
      return '\\n@@BLK' + idx + '@@\\n';
    }

    text = text.replace(/^ {0,3}(\`{3,}|~{3,})[ \\t]*([^\\n]*)\\n([\\s\\S]*?)(?:^ {0,3}(\\1)[ \\t]*(?=\\n|$)|(?![\\s\\S]))|^[ \\t]*((?:<\\?xml[^\\n]*\\?>\\s*)?<svg(?=[\\s>/]|$)(?:[^>]*?\\/>|[\\s\\S]*?(?:<\\/svg\\s*>|(?![\\s\\S]))))/gim, function(_, fence, info, code, closed, rawSvg) {
      if (rawSvg !== undefined) {
        return stashBlock(streaming && !/(?:<\\/svg\\s*>|^\\s*(?:<\\?xml[^\\n]*\\?>\\s*)?<svg[^>]*\\/>)$/i.test(rawSvg)
          ? '<div class="svg-pending">正在绘制示意图…</div>' : renderSvg(rawSvg));
      }
      var language = info.trim().split(/\\s+/)[0].toLowerCase();
      var isSvg = language === 'svg' || language === 'xml-svg' ||
        ((!language || language === 'xml' || language === 'html') && /^\\s*(?:<\\?xml[^\\n]*\\?>\\s*)?<svg(?=[\\s>/]|$)/i.test(code));
      if (isSvg) {
        return stashBlock(streaming && !closed
          ? '<div class="svg-pending">正在绘制示意图…</div>' : renderSvg(code));
      }
      return stashBlock('<pre><code>' + escHtml(code.replace(/\\n$/, '')) + '</code></pre>');
    });
    text = text.replace(/\\$\\$([\\s\\S]+?)\\$\\$/g, function(_, tex) {
      return stashBlock(renderMath(tex, true));
    });
    text = text.replace(/\\\\\\[([\\s\\S]+?)\\\\\\]/g, function(_, tex) {
      return stashBlock(renderMath(tex, true));
    });
    if (streaming) {
      text = text.replace(/(^|[^\\\\])\\$\\$[\\s\\S]*$/, function(_, pre) {
        return pre + stashBlock('<div class="math-pending">公式排版中…</div>');
      });
      text = text.replace(/\\\\\\[[\\s\\S]*$/, function() {
        return stashBlock('<div class="math-pending">公式排版中…</div>');
      });
    }

    var lines = text.split('\\n');
    var lastContentLine = lines.length - 1;
    while (lastContentLine >= 0 && !lines[lastContentLine].trim()) {
      lastContentLine--;
    }
    var out = [];
    var i = 0;

    while (i < lines.length) {
      var line = lines[i];
      var trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      var blkMatch = trimmed.match(/^@@BLK(\\d+)@@$/);
      if (blkMatch) {
        out.push(blocks[Number(blkMatch[1])] || '');
        i++;
        continue;
      }

      // Headings
      var hMatch = line.match(/^(#{1,3})\\s+(.+)$/);
      if (hMatch) {
        var level = hMatch[1].length;
        out.push('<h' + level + '>' + renderInline(hMatch[2], streaming && i === lastContentLine) + '</h' + level + '>');
        i++;
        continue;
      }

      // Blockquote
      if (/^>\\s?/.test(trimmed)) {
        var qLines = [];
        while (i < lines.length && /^>\\s?/.test(lines[i].trim())) {
          qLines.push(renderInline(lines[i].trim().replace(/^>\\s?/, ''), streaming && i === lastContentLine));
          i++;
        }
        out.push('<blockquote>' + qLines.join('<br/>') + '</blockquote>');
        continue;
      }

      // Markdown Table
      if (trimmed.indexOf('|') !== -1 && i + 1 < lines.length && /^\\|?\\s*[-:]+\\s*(\\|\\s*[-:]+\\s*)+\\|?$/.test(lines[i + 1].trim())) {
        var parseRow = function(r) {
          return r.trim().replace(/^\\|/, '').replace(/\\|$/, '').split('|').map(function(c) { return c.trim(); });
        };
        var headers = parseRow(line);
        i += 2;
        var bodyRows = [];
        while (i < lines.length && lines[i].trim().indexOf('|') !== -1) {
          bodyRows.push({ cells: parseRow(lines[i]), isTail: streaming && i === lastContentLine });
          i++;
        }
        var tbl = '<div class="table-wrap"><table><thead><tr>' + headers.map(function(h) { return '<th>' + renderInline(h, false) + '</th>'; }).join('') + '</tr></thead><tbody>';
        bodyRows.forEach(function(row) {
          tbl += '<tr>' + row.cells.map(function(c, cIdx) {
            return '<td>' + renderInline(c, row.isTail && cIdx === row.cells.length - 1) + '</td>';
          }).join('') + '</tr>';
        });
        tbl += '</tbody></table></div>';
        out.push(tbl);
        continue;
      }

      // Unordered list
      if (/^[-*+]\\s+/.test(trimmed)) {
        var items = [];
        while (i < lines.length && /^[-*+]\\s+/.test(lines[i].trim())) {
          items.push('<li>' + renderInline(lines[i].trim().replace(/^[-*+]\\s+/, ''), streaming && i === lastContentLine) + '</li>');
          i++;
        }
        out.push('<ul>' + items.join('') + '</ul>');
        continue;
      }

      // Ordered list
      if (/^\\d+\\.\\s+/.test(trimmed)) {
        var oItems = [];
        while (i < lines.length && /^\\d+\\.\\s+/.test(lines[i].trim())) {
          oItems.push('<li>' + renderInline(lines[i].trim().replace(/^\\d+\\.\\s+/, ''), streaming && i === lastContentLine) + '</li>');
          i++;
        }
        out.push('<ol>' + oItems.join('') + '</ol>');
        continue;
      }

      // Paragraph
      var pLines = [];
      while (i < lines.length) {
        var l = lines[i];
        var t = l.trim();
        if (!t || /^@@BLK\\d+@@$/.test(t) || /^(#{1,3})\\s+/.test(l) || /^>\\s?/.test(t) || /^[-*+]\\s+/.test(t) || /^\\d+\\.\\s+/.test(t)) {
          break;
        }
        pLines.push(renderInline(l, streaming && i === lastContentLine));
        i++;
      }
      // A block prefix without valid content (for example "# " during streaming)
      // may stop paragraph parsing without being consumed by a block rule.
      if (!pLines.length) {
        pLines.push(renderInline(line, streaming && i === lastContentLine));
        i++;
      }
      out.push('<p>' + pLines.join('<br/>') + '</p>');
    }

    if (streaming && pendingMath === 'inline-math') {
      var inlineDot = '<span class="math-inline-pending">…</span>';
      if (out.length > 0 && /<\\/(p|h[1-3]|li|blockquote)>$/.test(out[out.length - 1])) {
        out[out.length - 1] = out[out.length - 1].replace(/(<\\/(?:p|h[1-3]|li|blockquote)>)$/, inlineDot + '$1');
      } else {
        out.push('<p>' + inlineDot + '</p>');
      }
    } else if (streaming && pendingMath === 'block-math') {
      out.push('<div class="math-pending">公式排版中…</div>');
    }

    return out;
  }

  var root = document.getElementById('root');
  var rendered = staticCached && Boolean(root && root.hasChildNodes());
  var lastMarkdown;
  var lastStreaming = false;
  var lastPendingMath = 'none';
  var lastHtml = rendered ? root.innerHTML : undefined;
  var lastBlocks = [];
  var foreground;
  var requestId;
  var heightFrame;
  var heightTimer;
  var candidateHeight;
  var postedHeight;
  var shouldReportHtml = false;
  var reportedHtml;

  function applyBlocks(nextBlocks, forceFull) {
    var joined = nextBlocks.join('');
    if (!forceFull && joined === lastHtml && root.hasChildNodes()) {
      return;
    }
    if (
      forceFull ||
      typeof document.createElement !== 'function' ||
      !root.children ||
      typeof root.appendChild !== 'function' ||
      typeof root.removeChild !== 'function'
    ) {
      root.innerHTML = joined;
      lastHtml = joined;
      lastBlocks = nextBlocks.slice();
      return;
    }
    var common = 0;
    while (common < lastBlocks.length && common < nextBlocks.length && lastBlocks[common] === nextBlocks[common]) {
      common++;
    }
    if (common === lastBlocks.length && common === nextBlocks.length && root.children.length === nextBlocks.length) {
      return;
    }
    while (root.children.length > common && root.lastElementChild) {
      root.removeChild(root.lastElementChild);
    }
    if (common < nextBlocks.length) {
      var tmp = document.createElement('div');
      for (var bi = common; bi < nextBlocks.length; bi++) {
        tmp.innerHTML = nextBlocks[bi];
        while (tmp.firstChild) {
          root.appendChild(tmp.firstChild);
        }
      }
    }
    lastBlocks = nextBlocks.slice();
    lastHtml = joined;
  }

  function scheduleHeight() {
    if (heightFrame !== undefined) return;
    heightFrame = requestAnimationFrame(measureHeight);
    // Hidden or offscreen WebViews may not receive animation frames promptly.
    heightTimer = setTimeout(measureHeight, 80);
  }

  function measureHeight() {
    cancelAnimationFrame(heightFrame);
    clearTimeout(heightTimer);
    heightFrame = undefined;
    if (!rendered || !root || !window.ReactNativeWebView) return;
    if (!lastStreaming && Array.prototype.some.call(root.querySelectorAll('img'), function(img) {
      return !img.complete;
    })) {
      candidateHeight = undefined;
      return;
    }
    var bounds = root.getBoundingClientRect();
    var h = Math.ceil(bounds.height);
    if (h <= 0) return;
    // A finished reply only takes up space after its contents agree across two frames.
    if (!lastStreaming && (candidateHeight === undefined || Math.abs(h - candidateHeight) > 1)) {
      candidateHeight = h;
      scheduleHeight();
      return;
    }
    if (!lastStreaming) h = Math.max(h, candidateHeight);
    if (postedHeight !== undefined && Math.abs(h - postedHeight) <= 1) return;
    postedHeight = h;
    window.ReactNativeWebView.postMessage('height:' + foreground + ':' + requestId + ':' + h + ':' + bounds.width);
    if (!lastStreaming && shouldReportHtml && lastHtml && reportedHtml !== lastHtml) {
      reportedHtml = lastHtml;
      window.ReactNativeWebView.postMessage('html:' + foreground + ':' + requestId + ':' + lastHtml);
    }
  }

  window.__render = function(md, streaming, currentForeground, currentRequestId, pendingMath, reportHtml) {
    if (!root) return;
    var nextPending = pendingMath || 'none';
    foreground = currentForeground;
    requestId = currentRequestId;
    shouldReportHtml = Boolean(reportHtml);
    candidateHeight = undefined;
    postedHeight = undefined;
    try {
      var needsRestore = !rendered || !root.hasChildNodes();
      if (staticCached && !streaming && root.hasChildNodes()) {
        rendered = true;
        lastStreaming = false;
        lastMarkdown = md;
      } else if (needsRestore || md !== lastMarkdown || streaming !== lastStreaming || nextPending !== lastPendingMath) {
        var nextBlocks = renderMarkdownBlocks(md, streaming, nextPending);
        applyBlocks(nextBlocks, needsRestore);
        lastMarkdown = md;
        lastStreaming = streaming;
        lastPendingMath = nextPending;
      }
      rendered = root.hasChildNodes();
    } catch (e) {
      rendered = false;
    }
    if (!rendered) {
      if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage('render-error:' + foreground + ':' + requestId);
      return;
    }
    scheduleHeight();
  };

  window.__prewarm = function(jobId, md) {
    if (!root || !window.ReactNativeWebView) return;
    try {
      var blocks = renderMarkdownBlocks(md, false, 'none');
      var html = blocks.join('');
      root.innerHTML = html;
      var finish = function() {
        var bounds = root.getBoundingClientRect();
        var h = Math.ceil(bounds.height);
        window.ReactNativeWebView.postMessage('prewarm:' + jobId + ':' + h + ':' + bounds.width + ':' + html);
      };
      var pendingImgs = Array.prototype.filter.call(root.querySelectorAll('img'), function(img) {
        return !img.complete;
      });
      if (pendingImgs.length > 0) {
        var done = false;
        var once = function() {
          if (done) return;
          if (pendingImgs.some(function(img) { return !img.complete; })) return;
          done = true;
          setTimeout(finish, 16);
        };
        pendingImgs.forEach(function(img) {
          img.addEventListener('load', once);
          img.addEventListener('error', once);
        });
        setTimeout(function() {
          if (done) return;
          done = true;
          finish();
        }, 600);
      } else {
        setTimeout(finish, 16);
      }
    } catch (e) {
      window.ReactNativeWebView.postMessage('prewarm-error:' + jobId);
    }
  };

  if (root) {
    root.addEventListener('load', scheduleHeight, true);
    root.addEventListener('error', scheduleHeight, true);
    root.addEventListener('click', function(event) {
      var target = event && event.target;
      var img = null;
      if (target && typeof target.closest === 'function') {
        img = target.closest('img');
        if (!img) {
          var figure = target.closest('.svg-figure');
          if (figure && typeof figure.querySelector === 'function') {
            img = figure.querySelector('img');
          }
        }
      } else if (target && target.tagName && String(target.tagName).toUpperCase() === 'IMG') {
        img = target;
      }
      if (!img || !window.ReactNativeWebView) return;
      var src = typeof img.getAttribute === 'function' ? img.getAttribute('src') : img.src;
      if (!src || !/^(?:https?:\\/\\/|data:image\\/svg\\+xml,)/i.test(src)) return;
      window.ReactNativeWebView.postMessage('image:' + foreground + ':' + requestId + ':' + src);
    });
    if (typeof ResizeObserver !== 'undefined') {
      var ro = new ResizeObserver(scheduleHeight);
      ro.observe(root);
    }
  }
})();
</script>
</body>
</html>`;
}

export function MathMarkdownView({ content, theme, streaming = false, layoutWidth, heightCache, htmlCache, onLayoutReady, onPreviewImage }: MathMarkdownViewProps) {
  const latchedRichRef = useRef(false);
  const rich = useMemo(() => {
    if (streaming || latchedRichRef.current || needsRichMathRendering(content)) {
      latchedRichRef.current = true;
      return true;
    }
    return false;
  }, [content, streaming]);
  if (!rich) return <PlainMarkdownText content={content} theme={theme} />;
  const themeKey = [
    theme.textPrimary,
    theme.textSecondary,
    theme.subjectChinese,
    theme.bgSurface,
    theme.bgInset,
    theme.bgSubtle,
    theme.border,
  ].join('|');
  return (
    <RichMathMarkdownView
      key={themeKey}
      content={content}
      theme={theme}
      streaming={streaming}
      layoutWidth={layoutWidth}
      heightCache={heightCache}
      htmlCache={htmlCache}
      onLayoutReady={onLayoutReady}
      onPreviewImage={onPreviewImage}
    />
  );
}

function PlainMarkdownText({ content, theme }: Pick<MathMarkdownViewProps, 'content' | 'theme'>) {
  return (
    <Text selectable style={[styles.plainText, { color: theme.textPrimary }]}>
      {content}
    </Text>
  );
}

const RENDER_TIMEOUT_MS = 5000;

function RichMathMarkdownView({ content, theme, streaming = false, layoutWidth, heightCache, htmlCache, onLayoutReady, onPreviewImage }: MathMarkdownViewProps) {
  const cacheKey = useMemo(() => content.trim(), [content]);
  const [initialStaticHtml] = useState(() => (!streaming ? htmlCache?.get(cacheKey) : undefined));
  const [source] = useState(() => ({ html: buildHtmlShell(theme, initialStaticHtml) }));
  const cached = streaming ? undefined : heightCache.get(cacheKey);
  const cachedHeight = cached && layoutWidth > 0 && Math.abs(cached.width - layoutWidth) <= 2
    ? cached.height
    : null;
  const [renderer, setRenderer] = useState(() => ({
    instance: 0,
    foreground: 0,
    active: AppState.currentState !== 'background' && AppState.currentState !== 'inactive',
    retried: false,
    failed: false,
    height: initialStaticHtml && cachedHeight !== null ? cachedHeight : (null as number | null),
  }));
  const { instance, foreground, active, failed, height } = renderer;
  const reservedHeight = height ?? cachedHeight;
  const estimatedHeight = useMemo(
    () => (reservedHeight === null ? estimateMathMarkdownHeight(content, layoutWidth) : reservedHeight),
    [reservedHeight, content, layoutWidth],
  );
  const containerHeight = reservedHeight ?? estimatedHeight;

  // Report after React commits the measured height (or the plain-text fallback).
  useEffect(() => {
    if (failed || height !== null) onLayoutReady?.();
  }, [failed, height, onLayoutReady]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      setRenderer((current) => {
        const isActive = state === 'active';
        if (current.active === isActive) return current;
        if (!isActive) return { ...current, active: false };
        return {
          ...current,
          active: true,
          foreground: current.foreground + 1,
          instance: current.instance + Number(current.failed),
          retried: false,
          failed: false,
        };
      });
    });
    return () => subscription.remove();
  }, []);

  const recoverWebView = useCallback(() => {
    setRenderer((current) => {
      if (current.instance !== instance || current.foreground !== foreground || current.failed) return current;
      if (!current.active || current.retried) return { ...current, failed: true };
      return { ...current, instance: current.instance + 1, retried: true };
    });
  }, [instance, foreground]);

  const updateHeight = (measuredHeight: number, measuredWidth: number) => {
    const nextHeight = reservedHeight !== null && Math.abs(reservedHeight - measuredHeight) <= 2
      ? reservedHeight
      : measuredHeight;
    if (!streaming && layoutWidth > 0 && measuredWidth > 0 && Math.abs(layoutWidth - measuredWidth) <= 6) {
      setLruEntry(heightCache, cacheKey, { width: layoutWidth, height: nextHeight }, MAX_CACHED_HEIGHTS);
    }
    setRenderer((current) => {
      if (current.instance !== instance || current.foreground !== foreground || current.failed) return current;
      // Avoid downward micro-jitter while tokens are still streaming in.
      if (streaming && current.height !== null && nextHeight < current.height) return current;
      if (current.height === nextHeight) return current;
      return { ...current, height: nextHeight };
    });
  };

  const handleRenderedHtml = useCallback((renderedHtml: string) => {
    if (!htmlCache || streaming || !renderedHtml) return;
    setLruEntry(htmlCache, cacheKey, renderedHtml, MAX_CACHED_HTML);
  }, [htmlCache, streaming, cacheKey]);

  const shouldReportHtml = Boolean(htmlCache) && !streaming && !initialStaticHtml && !htmlCache?.has(cacheKey);

  if (failed) return <PlainMarkdownText content={content} theme={theme} />;

  return (
    <View style={[styles.richContainer, { height: containerHeight }]}>
      {height === null ? (
        <View pointerEvents="none" style={styles.skeletonWrap}>
          <View style={[styles.skeletonLine, { width: '92%', backgroundColor: theme.bgSubtle }]} />
          {containerHeight >= 68 ? (
            <View style={[styles.skeletonLine, { width: '76%', backgroundColor: theme.bgSubtle }]} />
          ) : null}
          {containerHeight >= 112 ? (
            <View style={[styles.skeletonLine, { width: '60%', backgroundColor: theme.bgSubtle }]} />
          ) : null}
        </View>
      ) : null}
      <View
        style={[StyleSheet.absoluteFill, { opacity: height === null ? 0 : 1 }]}
        pointerEvents={height === null ? 'none' : 'auto'}
        accessibilityElementsHidden={height === null}
        importantForAccessibility={height === null ? 'no-hide-descendants' : 'auto'}
      >
        <MarkdownWebView
          key={instance}
          source={source}
          content={content}
          streaming={streaming}
          active={active}
          foreground={foreground}
          layoutWidth={layoutWidth}
          reportHtml={shouldReportHtml}
          onFailure={recoverWebView}
          onHeight={updateHeight}
          onHtml={handleRenderedHtml}
          onPreviewImage={onPreviewImage}
        />
      </View>
    </View>
  );
}

const STREAM_RENDER_THROTTLE_MS = 100;

function MarkdownWebView({ source, content, streaming, active, foreground, layoutWidth, reportHtml, onFailure, onHeight, onHtml, onPreviewImage }: {
  source: { html: string };
  content: string;
  streaming: boolean;
  active: boolean;
  foreground: number;
  layoutWidth: number;
  reportHtml: boolean;
  onFailure: () => void;
  onHeight: (height: number, width: number) => void;
  onHtml: (html: string) => void;
  onPreviewImage?: (url: string) => void;
}) {
  const webViewRef = useRef<WebView>(null);
  const renderRequest = useRef(0);
  const lastInjectAt = useRef(0);
  const throttleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reportHtmlRef = useRef(reportHtml);
  reportHtmlRef.current = reportHtml;
  const prevNonContent = useRef({ streaming, foreground, loadCount: 0, layoutWidth });
  const [loadCount, setLoadCount] = useState(0);
  const [confirmedForeground, setConfirmedForeground] = useState<number | null>(null);

  const gated = useMemo(
    () => (streaming ? splitStreamingMarkdown(content) : { visible: content, pending: 'none' as PendingStreamingMath }),
    [content, streaming],
  );
  const visibleContent = gated.visible;
  const pendingMath = gated.pending;

  useEffect(() => {
    if (!active || !loadCount) return;
    // Wait until there is either visible text or a pending math placeholder to render.
    if (streaming && !visibleContent && pendingMath === 'none') return;
    const injectNow = () => {
      if (throttleTimer.current) {
        clearTimeout(throttleTimer.current);
        throttleTimer.current = null;
      }
      lastInjectAt.current = Date.now();
      const requestId = ++renderRequest.current;
      const js = `window.__render(${JSON.stringify(visibleContent)}, ${streaming}, ${foreground}, ${requestId}, ${JSON.stringify(pendingMath)}, ${reportHtmlRef.current ? 'true' : 'false'}); true;`;
      webViewRef.current?.injectJavaScript(js);
    };

    const prev = prevNonContent.current;
    const forceImmediate =
      !streaming ||
      prev.streaming !== streaming ||
      prev.foreground !== foreground ||
      prev.loadCount !== loadCount ||
      Math.abs(prev.layoutWidth - layoutWidth) > 0.5;
    prevNonContent.current = { streaming, foreground, loadCount, layoutWidth };

    const elapsed = Date.now() - lastInjectAt.current;
    if (forceImmediate || elapsed >= STREAM_RENDER_THROTTLE_MS) {
      injectNow();
    } else {
      if (throttleTimer.current) clearTimeout(throttleTimer.current);
      throttleTimer.current = setTimeout(injectNow, STREAM_RENDER_THROTTLE_MS - elapsed);
    }

    return () => {
      if (throttleTimer.current) {
        clearTimeout(throttleTimer.current);
        throttleTimer.current = null;
      }
    };
  }, [active, visibleContent, pendingMath, streaming, foreground, loadCount, layoutWidth]);

  useEffect(() => {
    if (!active || confirmedForeground === foreground) return;
    // The renderer may stop responding without a native process termination event.
    const timeout = setTimeout(onFailure, RENDER_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [active, confirmedForeground, foreground, onFailure]);

  const handleMessage = (event: WebViewMessageEvent) => {
    if (!active) return;
    const data = event.nativeEvent.data;
    const first = data.indexOf(':');
    if (first === -1) return;
    const type = data.slice(0, first);
    const second = data.indexOf(':', first + 1);
    if (second === -1) return;
    const replyForeground = data.slice(first + 1, second);
    const third = data.indexOf(':', second + 1);
    const replyRequest = third === -1 ? data.slice(second + 1) : data.slice(second + 1, third);
    const payload = third === -1 ? '' : data.slice(third + 1);
    if (replyForeground !== String(foreground) || replyRequest !== String(renderRequest.current)) return;
    if (type === 'render-error') {
      onFailure();
      return;
    }
    if (type === 'html') {
      if (payload) onHtml(payload);
      return;
    }
    if (type === 'image') {
      if (payload) onPreviewImage?.(payload);
      return;
    }
    if (type === 'height') {
      const sep = payload.indexOf(':');
      const measuredHeight = sep === -1 ? payload : payload.slice(0, sep);
      const measuredWidth = sep === -1 ? '0' : payload.slice(sep + 1);
      const height = Number(measuredHeight);
      if (Number.isFinite(height) && height > 0) {
        setConfirmedForeground(foreground);
        onHeight(height + 4, Number(measuredWidth));
      }
    }
  };

  return (
    <SafeWebView
      ref={webViewRef}
      originWhitelist={['*']}
      source={source}
      onLoad={() => {
        setConfirmedForeground(null);
        setLoadCount((count) => count + 1);
      }}
      onError={onFailure}
      onContentProcessDidTerminate={onFailure}
      onRenderProcessGone={onFailure}
      onMessage={handleMessage}
      scrollEnabled={false}
      bounces={false}
      overScrollMode="never"
      nestedScrollEnabled={false}
      automaticallyAdjustContentInsets={false}
      contentInsetAdjustmentBehavior="never"
      scalesPageToFit={false}
      textZoom={100}
      showsVerticalScrollIndicator={false}
      showsHorizontalScrollIndicator={false}
      javaScriptEnabled
      style={styles.webview}
    />
  );
}

interface PrewarmMessageItem {
  id: string;
  role: string;
  status?: string;
  content: string;
}

interface MathMarkdownPrewarmerProps {
  messages: PrewarmMessageItem[];
  theme: ThemeColors;
  layoutWidth: number;
  active: boolean;
  paused: boolean;
  heightCache: MathMarkdownHeightCache;
  htmlCache: MathMarkdownHtmlCache;
}

/**
 * Single hidden offscreen WebView that pre-renders KaTeX HTML and measures exact
 * heights for uncached history messages (bottom-to-top, matching upward scroll order)
 * so scrolling up through days of chat history hits both caches immediately.
 */
export const MathMarkdownPrewarmer = React.memo(function MathMarkdownPrewarmer({
  messages,
  theme,
  layoutWidth,
  active,
  paused,
  heightCache,
  htmlCache,
}: MathMarkdownPrewarmerProps) {
  const webViewRef = useRef<WebView>(null);
  const [loaded, setLoaded] = useState(false);
  const [source] = useState(() => ({ html: buildHtmlShell(theme) }));
  const queueRef = useRef<{ cacheKey: string; content: string }[]>([]);
  const inFlightRef = useRef<{ jobId: number; cacheKey: string } | null>(null);
  const jobSeqRef = useRef(0);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutWidthRef = useRef(layoutWidth);
  layoutWidthRef.current = layoutWidth;
  const activeRef = useRef(active);
  activeRef.current = active;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const dispatchNext = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (!loaded || !activeRef.current || pausedRef.current || inFlightRef.current || layoutWidthRef.current <= 0) {
      return;
    }
    while (queueRef.current.length > 0) {
      const next = queueRef.current.shift()!;
      const existingHeight = heightCache.get(next.cacheKey);
      const hasHeight =
        existingHeight != null && Math.abs(existingHeight.width - layoutWidthRef.current) <= 2;
      if (hasHeight && htmlCache.has(next.cacheKey)) {
        continue;
      }
      const jobId = ++jobSeqRef.current;
      inFlightRef.current = { jobId, cacheKey: next.cacheKey };
      const js = `window.__prewarm(${jobId}, ${JSON.stringify(next.content)}); true;`;
      webViewRef.current?.injectJavaScript(js);
      timeoutRef.current = setTimeout(() => {
        if (inFlightRef.current?.jobId === jobId) {
          inFlightRef.current = null;
          dispatchNext();
        }
      }, 1200);
      return;
    }
  }, [loaded, heightCache, htmlCache]);

  // Rebuild bottom-to-top uncached queue whenever messages or layoutWidth change.
  useEffect(() => {
    if (layoutWidth <= 0) return;
    const seen = new Set<string>();
    const pending: { cacheKey: string; content: string }[] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role !== 'assistant' || m.status === 'streaming' || !m.content) continue;
      if (!needsRichMathRendering(m.content)) continue;
      const cacheKey = m.content.trim();
      if (!cacheKey || seen.has(cacheKey)) continue;
      seen.add(cacheKey);
      const existingHeight = heightCache.get(cacheKey);
      const hasHeight = existingHeight != null && Math.abs(existingHeight.width - layoutWidth) <= 2;
      if (hasHeight && htmlCache.has(cacheKey)) continue;
      pending.push({ cacheKey, content: m.content });
    }
    queueRef.current = pending;
    dispatchNext();
  }, [messages, layoutWidth, active, paused, loaded, heightCache, htmlCache, dispatchNext]);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      inFlightRef.current = null;
    };
  }, []);

  const handleMessage = useCallback((event: WebViewMessageEvent) => {
    const data = event.nativeEvent.data;
    if (data.startsWith('prewarm-error:')) {
      const id = Number(data.slice('prewarm-error:'.length));
      if (inFlightRef.current?.jobId === id) {
        inFlightRef.current = null;
        dispatchNext();
      }
      return;
    }
    if (!data.startsWith('prewarm:')) return;
    const c1 = data.indexOf(':', 8);
    if (c1 === -1) return;
    const c2 = data.indexOf(':', c1 + 1);
    if (c2 === -1) return;
    const c3 = data.indexOf(':', c2 + 1);
    if (c3 === -1) return;
    const jobId = Number(data.slice(8, c1));
    const current = inFlightRef.current;
    if (!current || current.jobId !== jobId) return;
    inFlightRef.current = null;

    const measuredHeight = Number(data.slice(c1 + 1, c2));
    const measuredWidth = Number(data.slice(c2 + 1, c3));
    const renderedHtml = data.slice(c3 + 1);
    const width = layoutWidthRef.current;
    if (
      Number.isFinite(measuredHeight) &&
      measuredHeight > 0 &&
      width > 0 &&
      measuredWidth > 0 &&
      Math.abs(width - measuredWidth) <= 6
    ) {
      setLruEntry(heightCache, current.cacheKey, { width, height: measuredHeight + 4 }, MAX_CACHED_HEIGHTS);
    }
    if (renderedHtml) {
      setLruEntry(htmlCache, current.cacheKey, renderedHtml, MAX_CACHED_HTML);
    }
    dispatchNext();
  }, [heightCache, htmlCache, dispatchNext]);

  if (layoutWidth <= 0) return null;

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.prewarmer, { width: layoutWidth }]}
    >
      <SafeWebView
        ref={webViewRef}
        originWhitelist={['*']}
        source={source}
        onLoad={() => setLoaded(true)}
        onMessage={handleMessage}
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
        nestedScrollEnabled={false}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        scalesPageToFit={false}
        textZoom={100}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        javaScriptEnabled
        style={styles.webview}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  plainText: {
    fontSize: 15.5,
    lineHeight: 26,
  },
  richContainer: {
    width: '100%',
    position: 'relative',
  },
  skeletonWrap: {
    paddingVertical: 6,
    gap: 12,
  },
  skeletonLine: {
    height: 14,
    borderRadius: 7,
    opacity: 0.7,
  },
  prewarmer: {
    position: 'absolute',
    top: -100,
    left: 0,
    height: 1,
    opacity: 0,
  },
  webview: {
    flex: 1,
    backgroundColor: 'transparent',
  },
});
