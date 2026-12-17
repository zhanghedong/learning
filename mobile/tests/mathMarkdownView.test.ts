import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import katex from 'katex';
import ts from 'typescript';
import { splitStreamingMarkdown } from '../src/components/tutorStreamingMarkdown.ts';

const component = readFileSync(new URL('../src/components/MathMarkdownView.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(`${component}\nexport { buildHtmlShell };`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
}).outputText;
const componentExports = {} as {
  buildHtmlShell(theme: object, preRenderedHtml?: string): string;
  estimateMathMarkdownHeight(content: string, layoutWidth: number): number;
  needsRichMathRendering(text: string): boolean;
};
runInNewContext(compiled, {
  exports: componentExports,
  require: () => ({
    memo: (fn: unknown) => fn,
    StyleSheet: { create: Object },
    KATEX_CSS: '',
    KATEX_JS: '/*KATEX_BUNDLE*/',
  }),
});
const scripts = [...componentExports.buildHtmlShell({}).matchAll(/<script>([\s\S]*?)<\/script>/g)];
const renderer = scripts.at(-1)![1];

function openWebView(failRendering = false, preRenderedHtml?: string) {
  let html = preRenderedHtml ?? '';
  let writes = 0;
  let height = 42;
  const images: { complete: boolean }[] = [];
  let taskId = 0;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, () => void>();
  let resize = () => {};
  const resourceEvents = new Map<string, (event?: unknown) => void>();
  const root = {
    get innerHTML() { return html; },
    set innerHTML(value: string) {
      writes++;
      html = value;
    },
    getBoundingClientRect: () => ({ height, width: 360 }),
    querySelectorAll: () => images,
    addEventListener: (event: string, callback: (event?: unknown) => void) => resourceEvents.set(event, callback),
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
      constructor(callback: () => void) { resize = callback; }
      observe() { resize(); }
    },
    requestAnimationFrame: (callback: () => void) => {
      frames.set(++taskId, callback);
      return taskId;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    setTimeout: (callback: () => void) => {
      timers.set(++taskId, callback);
      return taskId;
    },
    clearTimeout: (id: number) => timers.delete(id),
  });
  const nextFrame = () => [...frames.values()].forEach((callback) => callback());
  const shellScripts = [...componentExports.buildHtmlShell({}, preRenderedHtml).matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const scriptToRun = shellScripts.at(-1)![1];
  runInContext(scriptToRun, context, { timeout: 1000 });
  nextFrame();
  if (!preRenderedHtml) {
    assert.equal(events.length, 0, 'the empty WebView must not replace the native text');
  }
  let requestId = 0;
  return {
    root,
    events,
    images,
    nextFrame,
    nextTimer: () => [...timers.values()].forEach((callback) => callback()),
    resize(nextHeight: number) {
      height = nextHeight;
      resize();
    },
    resourceEvent(event: string, payload?: unknown) {
      resourceEvents.get(event)?.(payload);
    },
    render(content: string, streaming = false, foreground = 0, settle = true, pendingMath = 'none', reportHtml = false) {
      runInContext(
        `window.__render(${JSON.stringify(content)}, ${streaming}, ${foreground}, ${++requestId}, ${JSON.stringify(pendingMath)}, ${reportHtml})`,
        context,
        { timeout: 1000 },
      );
      if (settle) {
        nextFrame();
        nextFrame();
      }
      return { html: root.innerHTML, writes };
    },
    prewarm(jobId: number, content: string) {
      runInContext(`window.__prewarm(${jobId}, ${JSON.stringify(content)})`, context, { timeout: 1000 });
      [...timers.values()].forEach((callback) => callback());
      return { html: root.innerHTML };
    },
  };
}

test('renders replies containing incomplete headings without hanging', () => {
  for (const streaming of [true, false]) {
    const webView = openWebView();
    const { html } = webView.render('**答案**\n\n# \n## 下一步\n1. 检查结果', streaming);
    assert.match(html, /<strong>答案<\/strong>/);
    assert.match(html, /<h2>下一步<\/h2><ol><li>检查结果<\/li><\/ol>/);
    assert.deepEqual(webView.events, ['height:0:1:42:360']);
  }
});

test('a renderer failure signals native text fallback', () => {
  const webView = openWebView(true);
  webView.render('**答案**', false, 2);
  assert.deepEqual(webView.events, ['render-error:2:1']);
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
  assert.equal(webView.events.at(-1), 'height:1:2:42:360');

  webView.root.innerHTML = '';
  const restored = webView.render(reply, false, 2);
  assert.equal(restored.html, initial.html);
  assert.equal(webView.events.at(-1), 'height:2:3:42:360');

  const extendedReply = reply + '\n\n**继续解答**';
  const updated = webView.render(extendedReply, true, 2);
  assert.match(updated.html, /<strong>继续解答<\/strong>/);
  assert.equal(updated.html.endsWith('<p><strong>继续解答</strong></p>'), true);
  assert.deepEqual(webView.render(extendedReply, false, 2), updated);
});

test('a historical math reply reports only the settled size and ignores one-point churn', () => {
  const webView = openWebView();
  webView.render(String.raw`\[\frac{1}{2}\]`, false, 0, false);
  webView.nextFrame();
  assert.deepEqual(webView.events, []);

  webView.resize(80);
  webView.resize(106);
  webView.nextFrame();
  assert.deepEqual(webView.events, []);
  webView.nextFrame();
  assert.deepEqual(webView.events, ['height:0:1:106:360']);

  for (const height of [107, 106, 107]) {
    webView.resize(height);
    webView.nextFrame();
  }
  assert.deepEqual(webView.events, ['height:0:1:106:360']);

  webView.resize(153);
  webView.nextFrame();
  webView.nextFrame();
  assert.deepEqual(webView.events, ['height:0:1:106:360', 'height:0:1:153:360']);
});

test('completed replies wait for embedded images but streamed replies can grow immediately', () => {
  const webView = openWebView();
  const pendingImage = { complete: false };
  webView.images.push(pendingImage);
  webView.render('**答案**');
  assert.deepEqual(webView.events, []);

  pendingImage.complete = true;
  webView.resize(125);
  webView.resourceEvent('load');
  webView.nextFrame();
  webView.nextFrame();
  assert.deepEqual(webView.events, ['height:0:1:125:360']);

  webView.render('**继续解答**', true, 0, false);
  webView.resize(140);
  webView.nextFrame();
  assert.equal(webView.events.at(-1), 'height:0:2:140:360');
});

test('an offscreen WebView can finish measuring before it receives animation frames', () => {
  const webView = openWebView();
  webView.render('**历史回复**', false, 0, false);
  webView.nextTimer();
  assert.deepEqual(webView.events, []);
  webView.nextTimer();
  webView.nextFrame();
  assert.deepEqual(webView.events, ['height:0:1:42:360']);
});

test('waits for incomplete LaTeX delimiters to close while streaming, then renders KaTeX', () => {
  const webView = openWebView();

  // Unclosed display math ($$ and \[) holds a stable placeholder while streaming.
  const pendingDollarBlock = webView.render('计算如下：\n$$\n\\frac{a+b}{c', true);
  assert.match(pendingDollarBlock.html, /<p>计算如下：<\/p>/);
  assert.match(pendingDollarBlock.html, /class="math-pending"/);
  assert.doesNotMatch(pendingDollarBlock.html, /\\frac/);

  const closedDollarBlock = webView.render('计算如下：\n$$\n\\frac{a+b}{c}\n$$', true);
  assert.doesNotMatch(closedDollarBlock.html, /class="math-pending"/);
  assert.match(closedDollarBlock.html, /class="math-block"/);
  assert.match(closedDollarBlock.html, /class="katex-display"/);

  const pendingBracketBlock = webView.render('步骤：\n\\[\n\\tan A = \\frac{BC}', true);
  assert.match(pendingBracketBlock.html, /class="math-pending"/);
  assert.doesNotMatch(pendingBracketBlock.html, /\\tan/);

  const closedBracketBlock = webView.render('步骤：\n\\[\n\\tan A = \\frac{BC}{AB}\n\\]', true);
  assert.doesNotMatch(closedBracketBlock.html, /class="math-pending"/);
  assert.match(closedBracketBlock.html, /class="katex-display"/);

  // Unclosed inline math ($ and \() waits until closed while streaming.
  const pendingInlineDollar = webView.render('由勾股定理得 $a^2 + b^2', true);
  assert.match(pendingInlineDollar.html, /class="math-inline-pending"/);
  assert.doesNotMatch(pendingInlineDollar.html, /a\^2/);

  const closedInlineDollar = webView.render('由勾股定理得 $a^2 + b^2 = c^2$，成立。', true);
  assert.doesNotMatch(closedInlineDollar.html, /class="math-inline-pending"/);
  assert.match(closedInlineDollar.html, /class="katex"/);

  const pendingInlineParen = webView.render('已知 \\(\\sin x + \\cos', true);
  assert.match(pendingInlineParen.html, /class="math-inline-pending"/);
  assert.doesNotMatch(pendingInlineParen.html, /\\sin/);

  // Currency and finished (non-streaming) unmatched $ render as normal text.
  const currencyStreaming = webView.render('价格一共是 $50 元', true);
  assert.doesNotMatch(currencyStreaming.html, /class="math-inline-pending"/);
  assert.match(currencyStreaming.html, /\$50 元/);

  const finishedUnclosed = webView.render('价格是 $5', false);
  assert.doesNotMatch(finishedUnclosed.html, /class="math-inline-pending"/);
  assert.match(finishedUnclosed.html, /\$5/);
});

test('splitStreamingMarkdown gates incomplete LaTeX before rendering and preserves code/currency', () => {
  // Complete formulas pass through cleanly
  assert.deepEqual(
    splitStreamingMarkdown('由 $a^2+b^2=c^2$ 和 $$\\frac{1}{2}$$ 得证'),
    { visible: '由 $a^2+b^2=c^2$ 和 $$\\frac{1}{2}$$ 得证', pending: 'none' },
  );

  // Unclosed block math ($$ and \[) holds back all partial LaTeX
  assert.deepEqual(
    splitStreamingMarkdown('推导：\n$$\n\\frac{a+b}{c'),
    { visible: '推导：\n', pending: 'block-math' },
  );
  assert.deepEqual(
    splitStreamingMarkdown('推导：\n\\[\n\\tan A = \\frac{BC}'),
    { visible: '推导：\n', pending: 'block-math' },
  );

  // Lone leading $ on a new line waits silently so $$ split across tokens never flickers
  assert.deepEqual(
    splitStreamingMarkdown('推导：\n$'),
    { visible: '推导：\n', pending: 'none' },
  );

  // Unclosed inline math ($ and \() holds back all partial LaTeX
  assert.deepEqual(
    splitStreamingMarkdown('所以 $x^2 + 2x'),
    { visible: '所以 ', pending: 'inline-math' },
  );
  assert.deepEqual(
    splitStreamingMarkdown('已知 \\(\\sin x'),
    { visible: '已知 ', pending: 'inline-math' },
  );

  // Trailing lone backslash waits silently for ( or [
  assert.deepEqual(
    splitStreamingMarkdown('已知 \\'),
    { visible: '已知 ', pending: 'none' },
  );

  // Currency and code blocks are not treated as unclosed LaTeX
  assert.deepEqual(
    splitStreamingMarkdown('一共 $50 元，买书用掉'),
    { visible: '一共 $50 元，买书用掉', pending: 'none' },
  );
  assert.deepEqual(
    splitStreamingMarkdown('```js\nconst price = "$100";\n```'),
    { visible: '```js\nconst price = "$100";\n```', pending: 'none' },
  );
  assert.deepEqual(
    splitStreamingMarkdown('行内代码 `$unclosed` 继续输出'),
    { visible: '行内代码 `$unclosed` 继续输出', pending: 'none' },
  );
});

test('WebView renders gated pendingMath placeholders cleanly and replaces them once closed', () => {
  const webView = openWebView();
  const s1 = splitStreamingMarkdown('步骤一：\n$$\n\\frac{a+b');
  const r1 = webView.render(s1.visible, true, 0, true, s1.pending);
  assert.match(r1.html, /<p>步骤一：<\/p><div class="math-pending">公式排版中…<\/div>/);

  // More partial tokens inside the same unclosed $$ produce identical visible+pending -> no extra DOM write
  const s2 = splitStreamingMarkdown('步骤一：\n$$\n\\frac{a+b}{c+d}');
  assert.deepEqual(s2, s1);
  const r2 = webView.render(s2.visible, true, 0, true, s2.pending);
  assert.equal(r2.writes, r1.writes);

  // Closing $$ renders the complete KaTeX block in one shot
  const s3 = splitStreamingMarkdown('步骤一：\n$$\n\\frac{a+b}{c+d}\n$$');
  assert.equal(s3.pending, 'none');
  const r3 = webView.render(s3.visible, true, 0, true, s3.pending);
  assert.doesNotMatch(r3.html, /math-pending/);
  assert.match(r3.html, /class="katex-display"/);
});

test('caches rendered KaTeX HTML and serves static shell without re-running KaTeX', () => {
  const liveWebView = openWebView();
  const reply = '结果：$$\\frac{1}{2}$$';
  const rendered = liveWebView.render(reply, false, 0, true, 'none', true);
  const htmlEvent = liveWebView.events.find((e) => e.startsWith('html:0:1:'));
  assert.ok(htmlEvent, 'completed reply should report rendered HTML once for caching');
  const cachedHtml = htmlEvent.slice('html:0:1:'.length);
  assert.equal(cachedHtml, rendered.html);

  // Static shell embeds the cached HTML and omits the KaTeX JS bundle
  const staticShell = componentExports.buildHtmlShell({}, cachedHtml);
  assert.equal(staticShell.includes('/*KATEX_BUNDLE*/'), false);
  assert.equal(staticShell.includes(`<div id="root">${cachedHtml}</div>`), true);

  // Mounting with cachedHtml does 0 DOM writes and still reports settled height
  const cachedWebView = openWebView(false, cachedHtml);
  const res = cachedWebView.render(reply, false, 0, true, 'none', false);
  assert.equal(res.writes, 0);
  assert.equal(res.html, cachedHtml);
  assert.deepEqual(cachedWebView.events, ['height:0:1:42:360']);
});

test('estimateMathMarkdownHeight scales with content and __prewarm returns height + KaTeX HTML', () => {
  const shortEst = componentExports.estimateMathMarkdownHeight('**答案**：$x = 2$', 350);
  const longEst = componentExports.estimateMathMarkdownHeight(
    '## 解题步骤\n\n首先我们列出方程组：\n\n$$\n\\begin{cases} x + y = 5 \\\\ 2x - y = 1 \\end{cases}\n$$\n\n将两式相加得到 $3x = 6$，所以 $x = 2$，代回可得 $y = 3$。',
    350,
  );
  assert.ok(shortEst >= 36 && shortEst < 90);
  assert.ok(longEst > shortEst + 100);

  const webView = openWebView();
  webView.resize(138);
  const { html } = webView.prewarm(7, '推导：$$\\frac{a+b}{2}$$');
  const event = webView.events.find((e) => e.startsWith('prewarm:7:138:360:'));
  assert.ok(event, 'prewarm should post jobId, height, width, and rendered HTML');
  assert.equal(event.slice('prewarm:7:138:360:'.length), html);
  assert.match(html, /class="katex-display"/);
});

test('renders markdown images and forwards taps on AI images and SVGs to preview', () => {
  assert.equal(componentExports.needsRichMathRendering('如图：![示意图](https://cdn.example.com/a.png)'), true);
  assert.equal(componentExports.needsRichMathRendering('普通文本回复'), false);

  const webView = openWebView();
  const { html } = webView.render('请看配图：![函数图像](https://cdn.example.com/graph.png?v=1&k=2)', false, 3);
  assert.match(html, /<img class="md-image" alt="函数图像" src="https:\/\/cdn\.example\.com\/graph\.png\?v=1&amp;k=2">/);

  // Disallowed schemes must not render as images
  const unsafe = webView.render('![bad](javascript:alert(1))', false, 3);
  assert.doesNotMatch(unsafe.html, /<img/);

  // Tapping an https image posts image:<foreground>:<requestId>:<src>
  webView.events.length = 0;
  webView.resourceEvent('click', {
    target: {
      closest: (sel: string) => (sel === 'img' ? { getAttribute: () => 'https://cdn.example.com/graph.png?v=1&k=2' } : null),
    },
  });
  assert.deepEqual(webView.events, ['image:3:2:https://cdn.example.com/graph.png?v=1&k=2']);

  // Tapping an SVG figure card posts the SVG data URI
  const svgUri = 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3C%2Fsvg%3E';
  webView.events.length = 0;
  webView.resourceEvent('click', {
    target: {
      closest: (sel: string) => (sel === '.svg-figure' ? { querySelector: () => ({ getAttribute: () => svgUri }) } : null),
    },
  });
  assert.deepEqual(webView.events, [`image:3:2:${svgUri}`]);

  // Tapping an unsafe scheme or non-image element posts nothing
  webView.events.length = 0;
  webView.resourceEvent('click', {
    target: {
      closest: (sel: string) => (sel === 'img' ? { getAttribute: () => 'javascript:alert(1)' } : null),
    },
  });
  webView.resourceEvent('click', { target: { closest: () => null } });
  assert.deepEqual(webView.events, []);
});
