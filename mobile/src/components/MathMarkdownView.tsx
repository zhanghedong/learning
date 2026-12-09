import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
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
}

const RICH_MARKER_RE = /(\$\$|\\\[|\\\(|(?<!\\)\$[^$\n]+?\$|\*\*|```|`[^`]+`|^#{1,3}\s|^[-*+]\s|^\d+\.\s|^>\s|^\|.+\|)/m;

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
  --code-bg: ${theme.bgInset};
  --border: ${theme.borderStrong};
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  color: var(--fg);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
  font-size: 15px;
  line-height: 1.65;
  word-break: break-word;
  overflow-x: hidden;
  -webkit-text-size-adjust: 100%;
}
#root {
  padding: 2px 0;
}
#root > :first-child { margin-top: 0; }
#root > :last-child { margin-bottom: 0; }
p { margin: 0 0 8px 0; }
h1, h2, h3 {
  margin: 12px 0 6px 0;
  font-weight: 700;
  line-height: 1.35;
}
h1 { font-size: 17px; }
h2 { font-size: 16px; }
h3 { font-size: 15px; }
ul, ol { margin: 4px 0 8px 0; padding-left: 20px; }
li { margin: 3px 0; }
blockquote {
  margin: 6px 0;
  padding: 4px 10px;
  border-left: 3px solid var(--accent);
  color: var(--muted);
  background: var(--code-bg);
  border-radius: 0 6px 6px 0;
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
  background: var(--code-bg);
  padding: 1px 5px;
  border-radius: 5px;
}
pre {
  margin: 6px 0;
  padding: 10px 12px;
  background: var(--code-bg);
  border-radius: 8px;
  overflow-x: auto;
}
pre code {
  background: transparent;
  padding: 0;
}
table {
  width: 100%;
  border-collapse: collapse;
  margin: 8px 0;
  font-size: 13.5px;
  display: block;
  overflow-x: auto;
}
th, td {
  border: 1px solid var(--border);
  padding: 6px 8px;
  text-align: left;
}
th {
  background: var(--code-bg);
  font-weight: 600;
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
.svg-figure svg {
  width: 100%;
  height: auto;
  max-height: 360px;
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
.cursor {
  display: inline-block;
  width: 2px;
  height: 1em;
  background: var(--accent);
  vertical-align: -2px;
  margin-left: 2px;
  animation: blink 0.9s infinite;
}
@keyframes blink {
  0%, 49% { opacity: 1; }
  50%, 100% { opacity: 0; }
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

  function sanitizeSvg(raw) {
    var s = raw.trim();
    // Strip dangerous tags/attributes while preserving SMIL animations (<animate>, <animateTransform>, <animateMotion>) and <style> @keyframes.
    s = s.replace(new RegExp('<scr' + 'ipt[\\\\s\\\\S]*?<\\\\/scr' + 'ipt>', 'gi'), '');
    s = s.replace(new RegExp('<foreignObject[\\\\s\\\\S]*?<\\\\/foreignObject>', 'gi'), '');
    s = s.replace(new RegExp('<iframe[\\\\s\\\\S]*?<\\\\/iframe>', 'gi'), '');
    s = s.replace(/\\son[a-z]+\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+)/gi, '');
    s = s.replace(/javascript:/gi, '');
    if (!/^<svg[\\s>]/i.test(s)) {
      return '<pre><code>' + escHtml(raw) + '</code></pre>';
    }
    return '<div class="svg-figure">' + s + '</div>';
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

    text = text.replace(/\`\`\`([a-zA-Z0-9_-]*)\\n([\\s\\S]*?)\`\`\`/g, function(_, lang, code) {
      var l = (lang || '').toLowerCase();
      if (l === 'svg' || l === 'xml-svg') {
        return stashBlock(sanitizeSvg(code));
      }
      return stashBlock('<pre><code>' + escHtml(code.replace(/\\n$/, '')) + '</code></pre>');
    });
    // While streaming an unclosed \`\`\`svg block, show a clean placeholder instead of flashing raw XML tags.
    if (streaming) {
      text = text.replace(/\`\`\`svg\\n[\\s\\S]*$/i, function() {
        return stashBlock('<div class="svg-pending">正在绘制动态示意图…</div>');
      });
    }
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
        var tbl = '<table><thead><tr>' + headers.map(function(h) { return '<th>' + renderInline(h) + '</th>'; }).join('') + '</tr></thead><tbody>';
        bodyRows.forEach(function(r) {
          tbl += '<tr>' + r.map(function(c) { return '<td>' + renderInline(c) + '</td>'; }).join('') + '</tr>';
        });
        tbl += '</tbody></table>';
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
      out.push('<p>' + pLines.join('<br/>') + '</p>');
    }

    var html = out.join('');
    if (streaming) {
      html += '<span class="cursor"></span>';
    }
    return html;
  }

  function postHeight() {
    var root = document.getElementById('root');
    if (!root || !window.ReactNativeWebView) return;
    var h = Math.ceil(root.getBoundingClientRect().height);
    if (h > 0) {
      window.ReactNativeWebView.postMessage(String(h));
    }
  }

  window.__render = function(md, streaming) {
    var root = document.getElementById('root');
    if (!root) return;
    root.innerHTML = renderMarkdown(md, !!streaming);
    postHeight();
    setTimeout(postHeight, 60);
  };

  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(function() { postHeight(); });
    ro.observe(document.getElementById('root'));
  }
})();
</script>
</body>
</html>`;
}

export function MathMarkdownView({ content, theme, streaming = false }: MathMarkdownViewProps) {
  const rich = useMemo(() => needsRichMathRendering(content), [content]);
  const webViewRef = useRef<WebView>(null);
  const [loaded, setLoaded] = useState(false);
  const [height, setHeight] = useState(28);

  const shellHtml = useMemo(
    () => buildHtmlShell(theme),
    [theme.textPrimary, theme.textSecondary, theme.subjectChinese, theme.bgInset, theme.borderStrong],
  );

  useEffect(() => {
    if (!rich || !loaded) return;
    const js = `window.__render(${JSON.stringify(content)}, ${streaming ? 'true' : 'false'}); true;`;
    webViewRef.current?.injectJavaScript(js);
  }, [content, streaming, rich, loaded]);

  if (!rich) {
    return (
      <Text selectable style={[styles.plainText, { color: theme.textPrimary }]}>
        {content}
        {streaming ? ' ▍' : ''}
      </Text>
    );
  }

  const handleMessage = (event: WebViewMessageEvent) => {
    const parsed = Number(event.nativeEvent.data);
    if (Number.isFinite(parsed) && parsed > 10 && Math.abs(parsed - height) > 1) {
      setHeight(parsed + 4);
    }
  };

  return (
    <View style={{ width: '100%', height }}>
      <SafeWebView
        ref={webViewRef}
        originWhitelist={['*']}
        source={{ html: shellHtml }}
        onLoadEnd={() => {
          setLoaded(true);
          const js = `window.__render(${JSON.stringify(content)}, ${streaming ? 'true' : 'false'}); true;`;
          webViewRef.current?.injectJavaScript(js);
        }}
        onMessage={handleMessage}
        scrollEnabled={false}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        javaScriptEnabled
        style={styles.webview}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  plainText: {
    fontSize: 15,
    lineHeight: 24,
  },
  webview: {
    flex: 1,
    backgroundColor: 'transparent',
  },
});
