import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext, runInNewContext } from 'node:vm';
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

function renderInWebView(content: string, streaming = false, failRendering = false) {
  const root = {
    innerHTML: '',
    getBoundingClientRect: () => ({ height: 42 }),
    hasChildNodes() {
      if (failRendering) throw new Error('render failed');
      return Boolean(this.innerHTML);
    },
  };
  const events: string[] = [];
  const context = createContext({
    content,
    streaming,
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
  runInContext('window.__render(content, streaming)', context, { timeout: 1000 });
  return { html: root.innerHTML, events };
}

test('renders replies containing incomplete headings without hanging', () => {
  for (const streaming of [true, false]) {
    const { html, events } = renderInWebView('**答案**\n\n# \n## 下一步\n1. 检查结果', streaming);
    assert.match(html, /<strong>答案<\/strong>/);
    assert.match(html, /<h2>下一步<\/h2><ol><li>检查结果<\/li><\/ol>/);
    assert.ok(events.includes('42'));
  }
});

test('a renderer failure signals native text fallback', () => {
  const { events } = renderInWebView('**答案**', false, true);
  assert.deepEqual(events, ['render-error']);
});
