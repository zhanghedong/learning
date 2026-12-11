import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import katex from 'katex';
import ts from 'typescript';

const component = readFileSync(new URL('../src/components/MathMarkdownView.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(`${component}\nexport { buildHtmlShell };`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
}).outputText;
const componentExports = {} as { buildHtmlShell(theme: object): string };
runInNewContext(compiled, {
  exports: componentExports,
  require: () => ({ StyleSheet: { create: Object }, KATEX_CSS: '', KATEX_JS: '' }),
});
const scripts = [...componentExports.buildHtmlShell({}).matchAll(/<script>([\s\S]*?)<\/script>/g)];
const renderer = scripts.at(-1)![1];

function openWebView(failRendering = false) {
  let html = '';
  let writes = 0;
  const root = {
    get innerHTML() { return html; },
    set innerHTML(value: string) {
      writes++;
      html = value;
    },
    getBoundingClientRect: () => ({ height: 42 }),
    hasChildNodes() {
      if (failRendering) throw new Error('render failed');
      return Boolean(this.innerHTML);
    },
  };
  const events: string[] = [];
  const context = createContext({
    katex,
    document: { getElementById: () => root },
    window: { ReactNativeWebView: { postMessage: (event: string) => events.push(event) } },
    ResizeObserver: class {
      private callback: () => void;
      constructor(callback: () => void) { this.callback = callback; }
      observe() { this.callback(); }
    },
    setTimeout: (callback: () => void) => callback(),
  });
  runInContext(renderer, context, { timeout: 1000 });
  assert.equal(events.length, 0, 'the empty WebView must not replace the native text');
  return {
    root,
    events,
    render(content: string, streaming = false, foreground = 0) {
      runInContext(
        `window.__render(${JSON.stringify(content)}, ${streaming}, ${foreground})`,
        context,
        { timeout: 1000 },
      );
      return { html: root.innerHTML, writes };
    },
  };
}

test('renders replies containing incomplete headings without hanging', () => {
  for (const streaming of [true, false]) {
    const webView = openWebView();
    const { html } = webView.render('**答案**\n\n# \n## 下一步\n1. 检查结果', streaming);
    assert.match(html, /<strong>答案<\/strong>/);
    assert.match(html, /<h2>下一步<\/h2><ol><li>检查结果<\/li><\/ol>/);
    assert.ok(webView.events.includes('height:0:42'));
  }
});

test('a renderer failure signals native text fallback', () => {
  const webView = openWebView(true);
  webView.render('**答案**', false, 2);
  assert.deepEqual(webView.events, ['render-error:2']);
});

test('foreground checks preserve rendered history and acknowledge the current foreground', () => {
  const webView = openWebView();
  const reply = String.raw`**三角函数**

\[
\tan A=\frac{BC}{AB}=\frac43
\]

| 函数 | 计算方法 |
|---|---|
| 正切 \(\tan A\) | 对边 ÷ 邻边 |`;
  const initial = webView.render(reply);
  assert.match(initial.html, /<strong>三角函数<\/strong>/);
  assert.match(initial.html, /class="katex-display"/);
  assert.match(initial.html, /<div class="table-wrap"><table>.*<td>正切 <span class="katex"/);

  assert.deepEqual(webView.render(reply, false, 1), initial);
  assert.equal(webView.events.at(-1), 'height:1:42');

  webView.root.innerHTML = '';
  const restored = webView.render(reply, false, 2);
  assert.equal(restored.html, initial.html);
  assert.equal(webView.events.at(-1), 'height:2:42');

  const extendedReply = reply + '\n\n**继续解答**';
  const updated = webView.render(extendedReply, true, 2);
  assert.match(updated.html, /<strong>继续解答<\/strong>/);
  assert.equal(updated.html.endsWith('<p><strong>继续解答</strong></p>'), true);
  assert.deepEqual(webView.render(extendedReply, false, 2), updated);
});
