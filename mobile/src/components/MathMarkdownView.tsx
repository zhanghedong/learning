import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import { type ThemeColors } from '../theme/tokens';
import { KATEX_CSS, KATEX_JS } from './katexOfflineAssets';

const SafeWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.RefObject<WebView | null> }
>;

interface MathMarkdownViewProps {
  content: string;
  theme: ThemeColors;
  streaming?: boolean;
  layoutWidth: number;
  heightCache: MathMarkdownHeightCache;
}

export type MathMarkdownHeightCache = Map<string, { width: number; height: number }>;
const MAX_CACHED_HEIGHTS = 160;

const RICH_MARKER_RE = /(\$\$|\\\[|\\\(|(?<!\\)\$[^$\n]+?\$|\*\*|```|^ {0,3}~{3,}|`[^`]+`|^#{1,3}\s|^[-*+]\s|^\d+\.\s|^>\s|^\|.+\||^\s*(?:<\?xml[^\n]*\?>\s*)?<svg(?=[\s>/]|$))/im;

export function needsRichMathRendering(text: string): boolean {
  if (!text) return false;
  return RICH_MARKER_RE.test(text);
}

function buildHtmlShell(theme: ThemeColors): string {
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
  text-align: center;
  padding: 2px 0;
}
.svg-figure {
  margin: 10px 0;
  padding: 10px;
  border-radius: 12px;
  background: var(--code-bg);
  border: 1px solid var(--border);
  overflow: hidden;
}
.svg-figure img {
  width: 100%;
  height: auto;
  max-height: 360px;
  object-fit: contain;
  display: block;
  margin: 0 auto;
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
<script>${KATEX_JS}</script>
</head>
<body>
<div id="root"></div>
<script>
(function() {
  function escHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function renderMath(tex, displayMode) {
    try {
      if (typeof katex !== 'undefined') {
        var html = katex.renderToString(tex.trim(), {
          displayMode: displayMode,
          throwOnError: false,
          strict: false
        });
        return displayMode ? '<div class="math-block">' + html + '</div>' : html;
      }
    } catch (e) {}
    return displayMode ? '<div class="math-block"><code>' + escHtml(tex) + '</code></div>' : '<code>' + escHtml(tex) + '</code>';
  }

  function renderInline(raw) {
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
    // \\( ... \\)
    s = s.replace(/\\\\\\(([\\s\\S]+?)\\\\\\)/g, function(_, tex) {
      return stash(renderMath(tex, false));
    });
    // $ ... $ (single line, non-empty, avoid currency like $5 alone unless closed)
    s = s.replace(/(^|[^\\\\])\\$([^$\\n]+?)\\$/g, function(_, pre, tex) {
      return pre + stash(renderMath(tex, false));
    });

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

  function renderMarkdown(md, streaming) {
    if (!md) return '';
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

    var lines = text.split('\\n');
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
        out.push('<h' + level + '>' + renderInline(hMatch[2]) + '</h' + level + '>');
        i++;
        continue;
      }

      // Blockquote
      if (/^>\\s?/.test(trimmed)) {
        var qLines = [];
        while (i < lines.length && /^>\\s?/.test(lines[i].trim())) {
          qLines.push(lines[i].trim().replace(/^>\\s?/, ''));
          i++;
        }
        out.push('<blockquote>' + qLines.map(renderInline).join('<br/>') + '</blockquote>');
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
          bodyRows.push(parseRow(lines[i]));
          i++;
        }
        var tbl = '<div class="table-wrap"><table><thead><tr>' + headers.map(function(h) { return '<th>' + renderInline(h) + '</th>'; }).join('') + '</tr></thead><tbody>';
        bodyRows.forEach(function(r) {
          tbl += '<tr>' + r.map(function(c) { return '<td>' + renderInline(c) + '</td>'; }).join('') + '</tr>';
        });
        tbl += '</tbody></table></div>';
        out.push(tbl);
        continue;
      }

      // Unordered list
      if (/^[-*+]\\s+/.test(trimmed)) {
        var items = [];
        while (i < lines.length && /^[-*+]\\s+/.test(lines[i].trim())) {
          items.push('<li>' + renderInline(lines[i].trim().replace(/^[-*+]\\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ul>' + items.join('') + '</ul>');
        continue;
      }

      // Ordered list
      if (/^\\d+\\.\\s+/.test(trimmed)) {
        var oItems = [];
        while (i < lines.length && /^\\d+\\.\\s+/.test(lines[i].trim())) {
          oItems.push('<li>' + renderInline(lines[i].trim().replace(/^\\d+\\.\\s+/, '')) + '</li>');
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
        pLines.push(renderInline(l));
        i++;
      }
      // A block prefix without valid content (for example "# " during streaming)
      // may stop paragraph parsing without being consumed by a block rule.
      if (!pLines.length) {
        pLines.push(renderInline(line));
        i++;
      }
      out.push('<p>' + pLines.join('<br/>') + '</p>');
    }

    return out.join('');
  }

  var rendered = false;
  var lastMarkdown;
  var lastStreaming;
  var lastHtml;
  var foreground;
  var requestId;
  var heightFrame;
  var heightTimer;
  var candidateHeight;
  var postedHeight;
  var root = document.getElementById('root');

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
  }

  window.__render = function(md, streaming, currentForeground, currentRequestId) {
    if (!root) return;
    foreground = currentForeground;
    requestId = currentRequestId;
    candidateHeight = undefined;
    postedHeight = undefined;
    try {
      var needsRestore = !rendered || !root.hasChildNodes();
      if (needsRestore || md !== lastMarkdown || streaming !== lastStreaming) {
        var html = renderMarkdown(md, streaming);
        if (needsRestore || html !== lastHtml) {
          root.innerHTML = html;
          lastHtml = html;
        }
        lastMarkdown = md;
        lastStreaming = streaming;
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

  if (root) {
    root.addEventListener('load', scheduleHeight, true);
    root.addEventListener('error', scheduleHeight, true);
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

export function MathMarkdownView({ content, theme, streaming = false, layoutWidth, heightCache }: MathMarkdownViewProps) {
  const rich = useMemo(() => needsRichMathRendering(content), [content]);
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

function RichMathMarkdownView({ content, theme, streaming = false, layoutWidth, heightCache }: MathMarkdownViewProps) {
  const [source] = useState(() => ({ html: buildHtmlShell(theme) }));
  const [renderer, setRenderer] = useState(() => ({
    instance: 0,
    foreground: 0,
    active: AppState.currentState !== 'background' && AppState.currentState !== 'inactive',
    retried: false,
    failed: false,
    height: null as number | null,
  }));
  const { instance, foreground, active, failed, height } = renderer;
  const cached = streaming ? undefined : heightCache.get(content);
  const cachedHeight = cached?.width === layoutWidth ? cached.height : null;
  const reservedHeight = height ?? cachedHeight;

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
    const nextHeight = reservedHeight !== null && Math.abs(reservedHeight - measuredHeight) <= 1
      ? reservedHeight
      : measuredHeight;
    if (!streaming && layoutWidth > 0 && Math.abs(layoutWidth - measuredWidth) <= 1) {
      heightCache.delete(content);
      heightCache.set(content, { width: layoutWidth, height: nextHeight });
      if (heightCache.size > MAX_CACHED_HEIGHTS) {
        const oldest = heightCache.keys().next();
        if (!oldest.done) heightCache.delete(oldest.value);
      }
    }
    setRenderer((current) => (
      current.instance === instance && current.foreground === foreground &&
      !current.failed && current.height !== nextHeight
        ? { ...current, height: nextHeight }
        : current
    ));
  };

  if (failed) return <PlainMarkdownText content={content} theme={theme} />;

  return (
    <View style={styles.richContainer}>
      {reservedHeight === null ? (
        <Text style={[styles.plainText, { color: theme.textSecondary }]}>正在排版…</Text>
      ) : null}
      <View
        style={reservedHeight === null
          ? styles.pendingWebView
          : { height: reservedHeight, opacity: height === null ? 0 : 1 }}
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
          onFailure={recoverWebView}
          onHeight={updateHeight}
        />
      </View>
    </View>
  );
}

function MarkdownWebView({ source, content, streaming, active, foreground, layoutWidth, onFailure, onHeight }: {
  source: { html: string };
  content: string;
  streaming: boolean;
  active: boolean;
  foreground: number;
  layoutWidth: number;
  onFailure: () => void;
  onHeight: (height: number, width: number) => void;
}) {
  const webViewRef = useRef<WebView>(null);
  const renderRequest = useRef(0);
  const [loadCount, setLoadCount] = useState(0);
  const [confirmedForeground, setConfirmedForeground] = useState<number | null>(null);

  useEffect(() => {
    if (!active || !loadCount) return;
    const requestId = ++renderRequest.current;
    const js = `window.__render(${JSON.stringify(content)}, ${streaming}, ${foreground}, ${requestId}); true;`;
    webViewRef.current?.injectJavaScript(js);
  }, [active, content, streaming, foreground, loadCount, layoutWidth]);

  useEffect(() => {
    if (!active || confirmedForeground === foreground) return;
    // The renderer may stop responding without a native process termination event.
    const timeout = setTimeout(onFailure, RENDER_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [active, confirmedForeground, foreground, onFailure]);

  const handleMessage = (event: WebViewMessageEvent) => {
    if (!active) return;
    const [type, replyForeground, replyRequest, measuredHeight, measuredWidth] = event.nativeEvent.data.split(':');
    if (replyForeground !== String(foreground) || replyRequest !== String(renderRequest.current)) return;
    if (type === 'render-error') {
      onFailure();
      return;
    }
    const height = Number(measuredHeight);
    if (type === 'height' && Number.isFinite(height) && height > 0) {
      setConfirmedForeground(foreground);
      onHeight(height + 4, Number(measuredWidth));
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
      showsVerticalScrollIndicator={false}
      showsHorizontalScrollIndicator={false}
      javaScriptEnabled
      style={styles.webview}
    />
  );
}

const styles = StyleSheet.create({
  plainText: {
    fontSize: 15.5,
    lineHeight: 26,
  },
  richContainer: { width: '100%' },
  pendingWebView: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 28,
    opacity: 0,
  },
  webview: {
    flex: 1,
    backgroundColor: 'transparent',
  },
});
