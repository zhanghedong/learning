(() => {
  const SESSION_KEY = 'review_admin_session_v1';
  const ADMIN_TABS = {
    content: 'tabContent',
    feedback: 'tabFeedback',
    rewards: 'tabRewards',
    report: 'tabReport',
    tutorLogs: 'tabTutorLogs',
    users: 'tabUsers',
    ai: 'tabAI',
    android: 'tabAndroid',
    privateChat: 'tabPrivateChat',
  };

  function createEmptyTutorLogsState() {
    return {
      students: [],
      summary: null,
      selectedUserId: '',
      mode: '',
      keyword: '',
      includeDeleted: true,
      sessions: [],
      totalSessions: 0,
      selectedSessionId: '',
      sessionDetail: null,
      listRequest: 0,
      detailRequest: 0,
    };
  }

  const state = {
    apiBase: '',
    token: '',
    user: null,
    activeTab: '',
    contentRoute: { subject: 'all', book: '', chapter: '' },
    books: [],
    booksLoaded: false,
    selectedId: '',
    draft: null,
    feedback: [],
    rewardsOverview: null,
    tutorLogs: createEmptyTutorLogsState(),
  };

  function saveStoredSession(token, user) {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ token, user }));
    } catch {}
  }

  function clearStoredSession() {
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch {}
  }

  function readStoredSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  const $ = (id) => document.getElementById(id);

  function showFlash(msg, isError = false) {
    const box = $('flashBox');
    box.textContent = msg;
    box.className = `notice ${isError ? 'notice-error' : 'notice-good'}`;
  }

  function clearFlash() {
    $('flashBox').className = 'notice hidden';
  }

  async function apiFetch(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    if (options.body && typeof options.body !== 'string' && !(options.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }
    const res = await fetch(`${state.apiBase}${path}`, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || `请求失败 (${res.status})`);
    }
    return data;
  }

  function stageName(stage) {
    return { primary: '小学', junior: '初中', senior: '高中', extra: '课外拓展' }[stage] || stage;
  }

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function navigateAdmin(tab, content = state.contentRoute) {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', tab);
    for (const key of ['subject', 'book', 'chapter']) {
      const value = content[key];
      if (tab === 'content' && value && !(key === 'subject' && value === 'all')) {
        url.searchParams.set(key, value);
      } else {
        url.searchParams.delete(key);
      }
    }
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
    return restoreAdminRoute();
  }

  async function restoreAdminRoute() {
    if (!state.user) return;
    const params = new URL(window.location.href).searchParams;
    const requestedTab = params.get('tab');
    const tab = Object.hasOwn(ADMIN_TABS, requestedTab) ? requestedTab : 'content';
    const changedTab = state.activeTab !== tab;
    state.activeTab = tab;
    if (changedTab) {
      closeBookModal(false);
      draftRequest++;
      for (const [key, id] of Object.entries(ADMIN_TABS)) {
        $(id).classList.toggle('hidden', key !== tab);
      }
      document.querySelectorAll('.admin-tab').forEach((btn) => {
        btn.classList.toggle('btn-primary', btn.dataset.tab === tab);
        btn.classList.toggle('btn-soft', btn.dataset.tab !== tab);
      });
    }
    try {
      if (tab === 'content') {
        const subject = params.get('subject');
        state.contentRoute = {
          subject: SUBJECT_TABS.some((item) => item.key === subject) ? subject : 'all',
          book: params.get('book') || '',
          chapter: params.get('chapter') || '',
        };
        if (changedTab || !state.booksLoaded) await loadBooks();
        else await renderContentSelection();
      }
      if (changedTab && tab === 'feedback') await loadFeedback();
      if (changedTab && tab === 'rewards') await loadRewards();
      if (changedTab && tab === 'report') await loadWeeklyReport();
      if (changedTab && tab === 'tutorLogs') await loadTutorLogs();
      if (changedTab && tab === 'users') await loadUsers();
      if (changedTab && tab === 'ai') await Promise.all([loadAIRouting(), loadAITutorPrompts()]);
      if (changedTab && tab === 'android') await loadAndroidReleases();
      if (changedTab && tab === 'privateChat') await loadPrivateChatAdmin();
    } catch (err) {
      if (state.user && state.activeTab === tab) showFlash(err.message, true);
    }
  }

  const aiRoutingPath = '/api/v1/admin/ai/model-routing';
  const aiModes = { socratic: '启发引导', explain: '直接精讲', chat: '自由聊天' };
  const aiPlatforms = { openrouter: 'OpenRouter', kuaipao: '快跑', mac_mini: 'Mac mini' };
  let aiPlanControls = {};

  function routeEditor(mode, slot, saved, options) {
    const prefix = `ai-${mode}-${slot}`;
    const label = slot === 'primary' ? '主线路' : '备用线路';
    const field = document.createElement('div');
    field.className = 'field';
    field.innerHTML = `
      <label for="${prefix}-platform">${label}平台</label>
      <select id="${prefix}-platform"></select>
      <label for="${prefix}-model">${label}模型</label>
      <input id="${prefix}-model" list="${prefix}-models" autocomplete="off" maxlength="200" placeholder="输入或选择模型 ID">
      <datalist id="${prefix}-models"></datalist>
      <select id="${prefix}-bridge-model" aria-label="${label} Mac mini 模型"></select>
      <label><input type="checkbox" style="width:auto;" /> 允许此模型接收图片</label>
      <div><button type="button" class="btn btn-soft">测试线路</button> <small role="status"></small></div>`;
    const [platform, bridgeModel] = field.querySelectorAll('select');
    const model = field.querySelector('input[list]');
    const modelLabel = field.querySelector(`label[for="${prefix}-model"]`);
    const suggestions = field.querySelector('datalist');
    const images = field.querySelector('input[type=checkbox]');
    const test = field.querySelector('button');
    const status = field.querySelector('small');
    if (slot === 'fallback') platform.add(new Option('不设置备用线路', ''));
    for (const [id, name] of Object.entries(aiPlatforms)) {
      const option = new Option(options[id].configured ? name : `${name}（未配置）`, id);
      option.disabled = !options[id].configured && id !== saved.platform;
      platform.add(option);
    }

    function updateImages() {
      const config = options[platform.value];
      const bridge = platform.value === 'mac_mini';
      const meta = config?.models.find((item) => item.id === bridgeModel.value);
      images.disabled = !config?.images || (bridge && !(meta?.images ||
        (platform.value === saved.platform && bridgeModel.value === saved.model && saved.images)));
      if (images.disabled) {
        const modelID = bridge ? bridgeModel.value : model.value.trim();
        images.checked = platform.value === saved.platform && modelID === saved.model && saved.images;
      }
      test.disabled = !config?.configured;
      status.textContent = '';
    }

    function setModel(value) {
      const config = options[platform.value];
      const bridge = platform.value === 'mac_mini';
      const visible = Boolean(config);
      model.hidden = !visible || bridge;
      model.disabled = !visible || bridge;
      model.required = visible && !bridge;
      bridgeModel.hidden = !bridge;
      bridgeModel.disabled = !bridge;
      modelLabel.htmlFor = bridge ? bridgeModel.id : model.id;
      modelLabel.hidden = !visible;
      images.parentElement.hidden = !visible;
      test.parentElement.hidden = !visible;
      suggestions.replaceChildren();
      bridgeModel.replaceChildren();
      if (bridge) {
        for (const item of config.models) {
          bridgeModel.add(new Option(item.id || '按 Mac mini 默认设置', item.id));
        }
        if (value && !config.models.some((item) => item.id === value)) {
          bridgeModel.add(new Option(`${value}（当前未上报）`, value));
        }
        bridgeModel.value = value ?? '';
      } else {
        for (const item of config?.models ?? []) {
          if (item.id) suggestions.append(new Option(item.id, item.id));
        }
        model.value = value ?? config?.models[0]?.id ?? '';
      }
      updateImages();
    }

    const read = () => ({
      platform: platform.value,
      model: platform.value === 'mac_mini' ? bridgeModel.value : model.value.trim(),
      images: images.checked,
    });
    platform.value = saved.platform;
    setModel(saved.model);
    images.checked = saved.images;
    platform.addEventListener('change', () => {
      images.checked = platform.value === 'mac_mini';
      setModel();
    });
    bridgeModel.addEventListener('change', updateImages);
    model.addEventListener('input', updateImages);
    images.addEventListener('change', () => { status.textContent = ''; });
    test.addEventListener('click', async () => {
      if (!model.checkValidity()) {
        model.reportValidity();
        return;
      }
      test.disabled = true;
      status.textContent = '正在测试…';
      const route = read();
      try {
        const result = await apiFetch(`${aiRoutingPath}/test`, { method: 'POST', body: { mode, route } });
        if (JSON.stringify(route) === JSON.stringify(read())) {
          status.textContent = result.ok ? '纯文本测试通过' : `测试失败（${result.code}）`;
        }
      } catch (err) {
        status.textContent = err.message;
      } finally {
        test.disabled = !options[platform.value]?.configured;
      }
    });
    return { field, read };
  }

  function renderAIRouting(settings) {
    $('aiRoutingStatus').textContent = settings.macMiniOnline ? 'Mac mini 在线' : 'Mac mini 离线';
    const container = $('aiModelPlans');
    container.replaceChildren();
    aiPlanControls = {};
    for (const [mode, label] of Object.entries(aiModes)) {
      const heading = document.createElement('h3');
      heading.textContent = label;
      const row = document.createElement('div');
      row.className = 'grid-2';
      const plan = settings.plans[mode];
      const primary = routeEditor(mode, 'primary', plan.primary, settings.platforms);
      const fallback = routeEditor(mode, 'fallback', plan.fallback, settings.platforms);
      aiPlanControls[mode] = { primary, fallback };
      row.append(primary.field, fallback.field);
      container.append(heading, row);
    }
  }

  async function loadAIRouting() {
    $('aiRoutingFields').disabled = true;
    $('aiRoutingStatus').textContent = '正在读取线路设置…';
    try {
      renderAIRouting(await apiFetch(aiRoutingPath));
      $('aiRoutingFields').disabled = false;
    } catch (err) {
      $('aiRoutingStatus').textContent = err.message;
    }
  }

  $('aiRoutingForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fields = $('aiRoutingFields');
    fields.disabled = true;
    try {
      const plans = Object.fromEntries(Object.entries(aiPlanControls).map(([mode, editor]) => [
        mode, { primary: editor.primary.read(), fallback: editor.fallback.read() },
      ]));
      renderAIRouting(await apiFetch(aiRoutingPath, { method: 'PUT', body: plans }));
      showFlash('AI 服务线路已保存');
    } catch (err) {
      showFlash(err.message, true);
    } finally {
      fields.disabled = false;
    }
  });

  const aiTutorPromptEditors = Array.from(document.querySelectorAll('[data-ai-tutor-prompt]'), (form) => {
    const key = form.dataset.aiTutorPrompt;
    const path = `/api/v1/admin/ai/tutor-prompts/${key}`;
    const fields = form.querySelector('fieldset');
    const input = form.querySelector('textarea');
    const status = form.querySelector('[role="status"]');
    const reset = form.querySelector('button[type="button"]');
    let settings;
    let loadID = 0;
    let savingToken = '';

    const render = (data) => {
      settings = data;
      input.value = data.prompt;
    };

    reset.addEventListener('click', () => {
      input.value = settings.defaultPrompt;
      status.textContent = '已填入默认提示词，保存后生效。';
      input.focus();
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (fields.disabled) return;
      const prompt = input.value.trim();
      if ([...prompt].length > settings.maxLength) {
        status.textContent = `提示词最多 ${settings.maxLength} 个字符。`;
        input.focus();
        return;
      }
      const requestID = loadID;
      const token = state.token;
      savingToken = token;
      fields.disabled = true;
      status.textContent = '正在保存…';
      try {
        const saved = await apiFetch(path, { method: 'PUT', body: { prompt } });
        if (requestID !== loadID) return;
        render(saved);
        status.textContent = key.endsWith('-summary') ? '已保存，对下一次后台摘要生效。' : '已保存，对下一条提问生效。';
      } catch (err) {
        if (requestID === loadID) status.textContent = err.message;
      } finally {
        if (savingToken === token) savingToken = '';
        if (requestID === loadID) fields.disabled = false;
      }
    });

    return async () => {
      if (savingToken && savingToken === state.token) return;
      const requestID = ++loadID;
      fields.disabled = true;
      input.value = '';
      status.textContent = '正在读取提示词…';
      try {
        const loaded = await apiFetch(path);
        if (requestID !== loadID) return;
        render(loaded);
        fields.disabled = false;
        status.textContent = '';
      } catch (err) {
        if (requestID === loadID) status.textContent = err.message;
      }
    };
  });

  async function loadAITutorPrompts() {
    await Promise.all(aiTutorPromptEditors.map((load) => load()));
  }

  const SUBJECT_TABS = [
    { key: 'all', label: '全部' },
    { key: 'chinese', label: '语文字词' },
    { key: 'poem', label: '古诗文' },
    { key: 'english', label: '英语单词' },
    { key: 'extra', label: '课外拓展' },
  ];

  function getFilteredBooks() {
    const { subject } = state.contentRoute;
    if (subject === 'all') return state.books;
    return state.books.filter((b) => b.subjectId === subject);
  }

  function renderSubjectTabs() {
    const nav = $('subjectFilterTabs');
    if (!nav) return;
    nav.innerHTML = SUBJECT_TABS.map((t) => {
      const count = t.key === 'all'
        ? state.books.length
        : state.books.filter((b) => b.subjectId === t.key).length;
      const active = state.contentRoute.subject === t.key;
      return `
        <button type="button" class="subject-tab ${active ? 'active' : ''}" data-subject-tab="${esc(t.key)}">
          <span>${esc(t.label)}</span>
          <span class="subject-tab-count">${count}</span>
        </button>
      `;
    }).join('');
    nav.querySelectorAll('[data-subject-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const subject = btn.dataset.subjectTab;
        if (subject === state.contentRoute.subject) return;
        navigateAdmin('content', {
          subject,
          book: '',
          chapter: '',
        });
      });
    });
  }

  async function loadBooks() {
    const token = state.token;
    const data = await apiFetch('/api/v1/admin/content/textbooks');
    if (!state.user || token !== state.token) return;
    state.books = data.textbooks || [];
    state.booksLoaded = true;
    if (state.activeTab === 'content') await renderContentSelection(true);
  }

  let applyChapterFilter;
  let draftRequest = 0;

  function syncBodyScrollLock() {
    const bookOpen = $('bookModalBackdrop') && !$('bookModalBackdrop').classList.contains('hidden');
    const quickOpen = Boolean($('quickReviewRoot')?.innerHTML.trim());
    document.body.style.overflow = (bookOpen || quickOpen) ? 'hidden' : '';
  }

  function closeBookModal(updateRoute = false) {
    closeQuickReview();
    const backdrop = $('bookModalBackdrop');
    if (backdrop) backdrop.classList.add('hidden');
    state.selectedId = '';
    state.draft = null;
    syncBodyScrollLock();
    if (updateRoute && state.activeTab === 'content' && state.contentRoute.book) {
      navigateAdmin('content', { ...state.contentRoute, book: '', chapter: '' });
    } else if (state.activeTab === 'content' && state.booksLoaded) {
      renderBookList();
    }
  }

  async function renderContentSelection(reload = false) {
    renderSubjectTabs();
    const visibleBooks = getFilteredBooks();
    const requestedBookId = state.contentRoute.book;
    const book = requestedBookId
      ? (visibleBooks.find((item) => item.id === requestedBookId) || state.books.find((item) => item.id === requestedBookId))
      : null;
    if (!book) {
      closeQuickReview();
      const backdrop = $('bookModalBackdrop');
      if (backdrop) backdrop.classList.add('hidden');
      state.selectedId = '';
      state.draft = null;
      syncBodyScrollLock();
      renderBookList();
      return;
    }
    const backdrop = $('bookModalBackdrop');
    if (backdrop) backdrop.classList.remove('hidden');
    syncBodyScrollLock();
    if (state.selectedId !== book.id) {
      closeQuickReview();
      state.selectedId = book.id;
      state.draft = null;
      $('editorPane').innerHTML = `
        <div class="book-modal-header" style="display:flex;justify-content:space-between;align-items:center;">
          <h2 style="font-size:18px;margin:0;">${esc(book.title)}</h2>
          <button class="btn btn-soft" id="closeBookModalBtn" type="button" style="min-height:34px;padding:0 12px;font-size:13px;">关闭</button>
        </div>
        <div class="book-modal-body">
          <p style="color:var(--text-secondary);">正在读取教材卡片…</p>
        </div>
      `;
      $('closeBookModalBtn')?.addEventListener('click', () => closeBookModal(true));
    }
    renderBookList();
    if (reload || !state.draft) await loadDraft(book.id);
    else applyChapterFilter();
  }

  async function loadDraft(id) {
    if (state.activeTab !== 'content' || state.selectedId !== id) return;
    const request = ++draftRequest;
    const draft = await apiFetch(`/api/v1/admin/content/textbooks/${encodeURIComponent(id)}`);
    if (request !== draftRequest || state.activeTab !== 'content' || state.selectedId !== id) return;
    state.draft = draft;
    renderDraft();
  }

  function formatCardReadable(c) {
    const p = c.prompt || {};
    const a = c.answer || {};
    if (c.templateType === 'english') {
      const head = [a.word || a.en, a.pos, a.phonetic].filter(Boolean).join('  ');
      const sub = [p.zh || p.word || p.en, a.zh || a.meaning, a.example].filter(Boolean).join(' · ');
      return { head: head || p.zh || c.id, sub };
    }
    if (c.templateType === 'word') {
      const head = [a.hanzi, p.pinyin ? `(${p.pinyin})` : ''].filter(Boolean).join('  ');
      const sub = [a.meaning, p.meta].filter(Boolean).join(' · ');
      return { head: head || p.pinyin || c.id, sub };
    }
    if (c.templateType === 'poem') {
      const head = [p.title, p.author].filter(Boolean).join('  ');
      const lines = Array.isArray(p.lines) ? p.lines.join(' ') : '';
      return { head: head || c.id, sub: lines.slice(0, 120) + (lines.length > 120 ? '…' : '') };
    }
    const head = p.question || c.id;
    const sub = [a.answer, a.detail].filter(Boolean).join(' · ');
    return { head, sub: sub.slice(0, 140) + (sub.length > 140 ? '…' : '') };
  }

  let quickReviewCleanup = null;

  function closeQuickReview() {
    if (quickReviewCleanup) {
      quickReviewCleanup();
      quickReviewCleanup = null;
    }
    const root = $('quickReviewRoot');
    if (root) root.innerHTML = '';
    syncBodyScrollLock();
  }

  function renderQuickCardDetail(c, unitName) {
    const p = c.prompt || {};
    const a = c.answer || {};
    let frontHtml = '';
    let backHtml = '';

    if (c.templateType === 'word') {
      frontHtml = `
        <div class="review-card-primary">${esc(p.pinyin || '（无拼音）')}</div>
        ${p.hint ? `<div class="review-card-secondary">${esc(p.hint)}</div>` : ''}
        ${p.meta ? `<div class="review-card-secondary" style="font-size:12.5px;color:var(--text-muted);">${esc(p.meta)}</div>` : ''}
      `;
      backHtml = `
        <div class="review-card-answer-main">${esc(a.hanzi || '（无汉字）')}</div>
        ${a.meaning ? `<div class="review-card-secondary">${esc(a.meaning)}</div>` : ''}
        ${a.example ? `<div class="review-card-example">${esc(a.example)}</div>` : ''}
      `;
    } else if (c.templateType === 'english') {
      const frontMain = p.word || p.en || p.zh || '（无正面内容）';
      const backWord = a.word || a.en || '';
      const phoneticLine = [a.pos, a.phonetic].filter(Boolean).join('  ');
      const backZh = a.zh || a.meaning || '';
      frontHtml = `
        <div class="review-card-primary">${esc(frontMain)}</div>
        ${p.meta ? `<div class="review-card-secondary" style="font-size:12.5px;color:var(--text-muted);">${esc(p.meta)}</div>` : ''}
      `;
      backHtml = `
        ${backWord ? `<div class="review-card-answer-main">${esc(backWord)}</div>` : ''}
        ${phoneticLine ? `<div class="review-card-secondary">${esc(phoneticLine)}</div>` : ''}
        ${backZh ? `<div class="review-card-secondary" style="color:var(--text-primary);">${esc(backZh)}</div>` : ''}
        ${a.example ? `<div class="review-card-example">${esc(a.example)}</div>` : ''}
      `;
    } else if (c.templateType === 'poem') {
      const lines = Array.isArray(p.lines) ? p.lines : [];
      frontHtml = `
        <div class="review-card-primary">${esc(p.title || '（无标题）')}</div>
        ${p.author ? `<div class="review-card-secondary">${esc(p.author)}</div>` : ''}
        ${p.meta ? `<div class="review-card-secondary" style="font-size:12.5px;color:var(--text-muted);">${esc(p.meta)}</div>` : ''}
      `;
      backHtml = `
        ${lines.length > 0 ? `<div class="review-poem-lines">${lines.map((line) => `<div>${esc(line)}</div>`).join('')}</div>` : '<div class="review-card-secondary">（无正文）</div>'}
        ${a.keywordNote ? `<div class="review-card-example">${esc(a.keywordNote)}</div>` : ''}
      `;
    } else {
      frontHtml = `
        <div class="review-card-primary">${esc(p.question || '（无题目）')}</div>
        ${p.hint ? `<div class="review-card-secondary">${esc(p.hint)}</div>` : ''}
        ${p.meta ? `<div class="review-card-secondary" style="font-size:12.5px;color:var(--text-muted);">${esc(p.meta)}</div>` : ''}
      `;
      backHtml = `
        <div class="review-card-answer-main" style="font-size:20px;white-space:pre-wrap;">${esc(a.answer || '（无答案）')}</div>
        ${a.detail ? `<div class="review-card-example">${esc(a.detail)}</div>` : ''}
      `;
    }

    return `
      <div class="review-card-sheet ${c.archived ? 'is-archived' : ''}">
        <div class="review-card-meta">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge ${c.archived ? 'badge-archived' : 'badge-good'}">${c.archived ? '已下架' : '已上架'}</span>
            ${unitName ? `<span class="badge badge-neutral">${esc(unitName)}</span>` : ''}
          </div>
          <span style="font-size:12px;color:var(--text-muted);">${esc(c.templateType)} · ${esc(c.id)}</span>
        </div>
        <div class="review-card-front">
          <div class="review-card-section-label">正面</div>
          ${frontHtml}
        </div>
        <div class="review-card-divider"></div>
        <div class="review-card-back">
          <div class="review-card-section-label">背面 / 答案</div>
          ${backHtml}
        </div>
      </div>
    `;
  }

  function renderBookList() {
    const list = $('bookList');
    const visibleBooks = getFilteredBooks();
    if (visibleBooks.length === 0) {
      list.innerHTML = '<div class="card" style="grid-column:1 / -1;color:var(--text-secondary);font-size:14px;text-align:center;padding:36px 20px;">当前学科下暂无教材，可点击上方「+ 新建教材」添加。</div>';
      return;
    }
    list.innerHTML = visibleBooks.map((b) => {
      const isArchived = b.status === 'archived';
      const statusBadge = isArchived
        ? '<span class="badge badge-neutral">已下架</span>'
        : b.publishedVersion > 0
          ? `<span class="badge badge-good">已上架 v${b.publishedVersion}</span>`
          : '<span class="badge badge-neutral">草稿</span>';
      return `
        <div class="book-card ${b.id === state.selectedId ? 'selected' : ''} ${isArchived ? 'is-archived' : ''}" data-book-id="${esc(b.id)}" tabindex="0" role="button">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge badge-${esc(b.subjectId)}">${esc(stageName(b.stage))} · ${esc(b.gradeLabel || '通用')}</span>
            ${statusBadge}
          </div>
          <div style="font-weight:700;font-size:16px;line-height:1.45;color:var(--text-primary);">${esc(b.title)}</div>
          ${b.publisher ? `<div style="font-size:12.5px;color:var(--text-muted);">${esc(b.publisher)}</div>` : ''}
          <div class="book-card-footer">
            <span>${b.cardCount} 张有效卡片</span>
            <span class="book-card-action">管理卡片 →</span>
          </div>
        </div>
      `;
    }).join('');
    list.querySelectorAll('[data-book-id]').forEach((el) => {
      const openBook = () => {
        navigateAdmin('content', { ...state.contentRoute, book: el.dataset.bookId, chapter: '' });
      };
      el.addEventListener('click', openBook);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openBook();
        }
      });
    });
  }

  function renderDraft() {
    const d = state.draft;
    if (!d) return;
    const tb = d.textbook;
    const nodes = d.nodes || [];
    const nodeMap = new Map(nodes.map((n) => [n.id, n.title]));
    const allCards = d.cards || [];
    const getCounts = () => {
      let active = 0;
      let archived = 0;
      for (const c of allCards) {
        if (c.archived) archived++;
        else active++;
      }
      return { active, archived, total: allCards.length };
    };
    const initialCounts = getCounts();
    const isArchived = tb.status === 'archived';

    $('editorPane').innerHTML = `
      <div class="book-modal-header">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
          <div>
            <span class="badge badge-${esc(tb.subjectId)}">${esc(stageName(tb.stage))} · ${esc(tb.gradeLabel || '通用')}</span>
            <span class="badge ${isArchived ? 'badge-neutral' : 'badge-good'}" style="margin-left:6px;">
              ${isArchived ? '已下架（学生端隐藏）' : tb.publishedVersion > 0 ? `已上架 · v${tb.publishedVersion}` : '草稿'}
            </span>
            <div id="titleViewRow" style="display:flex;align-items:center;gap:10px;margin-top:8px;flex-wrap:wrap;">
              <h2 style="font-size:20px;margin:0;">${esc(tb.title)}</h2>
              <button class="btn btn-soft" id="editTitleBtn" type="button" style="min-height:30px;padding:0 10px;font-size:12.5px;">编辑标题</button>
            </div>
            <form id="editTitleForm" class="hidden" style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;">
              <input id="editTitleInput" type="text" required value="${esc(tb.title)}" style="height:36px;min-width:260px;flex:1;padding:0 10px;border-radius:8px;border:1px solid var(--border-strong);background:var(--bg-paper);font-size:15px;font-weight:600;" />
              <button class="btn btn-primary" type="submit" style="min-height:36px;padding:0 14px;font-size:13px;">保存</button>
              <button class="btn btn-soft" id="cancelEditTitleBtn" type="button" style="min-height:36px;padding:0 12px;font-size:13px;">取消</button>
            </form>
            <p id="bookMetaSummary" style="font-size:12.5px;color:var(--text-secondary);margin-top:4px;">
              共 ${nodes.length} 个章节 · 已上架：${initialCounts.active} 张${initialCounts.archived > 0 ? ` · 已下架：${initialCounts.archived} 张` : ''}
            </p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button class="btn btn-primary" id="quickReviewBtn" type="button" ${allCards.length === 0 ? 'disabled' : ''}>快速过卡</button>
            <button class="btn btn-soft" id="toggleEditToolsBtn" type="button">+ 新增 / 批量导入</button>
            <button class="btn ${isArchived ? 'btn-primary' : 'btn-soft'}" id="toggleStatusBtn" type="button" ${isArchived && tb.publishedVersion === 0 ? 'disabled' : ''}>
              ${isArchived ? '重新上架' : '下架教材'}
            </button>
            <button class="btn btn-good" id="publishBtn" type="button">发布新版本 (v${tb.publishedVersion + 1})</button>
            <button class="btn btn-soft" id="closeBookModalBtn" type="button">关闭</button>
          </div>
        </div>
      </div>

      <div class="book-modal-body">
        <!-- Collapsible Editing & Batch Import Tools -->
      <div id="editToolsPanel" class="hidden" style="margin-bottom:18px;">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px;">
          <form id="addNodeForm" style="padding:14px;background:var(--bg-paper);border-radius:12px;border:1px solid var(--border);">
            <div style="font-weight:600;font-size:14px;margin-bottom:10px;">新增目录节点（单元/课次/分组）</div>
            <div class="field">
              <label>节点名称</label>
              <input id="nodeTitle" required placeholder="如：第一单元 · 第2课" />
            </div>
            <button class="btn btn-soft" type="submit" style="width:100%;">添加目录</button>
          </form>

          <form id="addCardForm" style="padding:14px;background:var(--bg-paper);border-radius:12px;border:1px solid var(--border);">
            <div style="font-weight:600;font-size:14px;margin-bottom:10px;">快速新增卡片</div>
            <div class="field">
              <label>所属目录</label>
              <select id="cardNodeId" required>
                ${nodes.map((n) => `<option value="${esc(n.id)}">${esc(n.title)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>卡片模板</label>
              <select id="cardTemplate">
                <option value="word">拼音字词卡</option>
                <option value="english">英语词句卡</option>
                <option value="qa">通用问答/概念卡</option>
              </select>
            </div>
            <div class="field">
              <label>正面（拼音 / 中文词义 / 问题）</label>
              <input id="cardPrompt" required placeholder="如：ruì bù kě dāng" />
            </div>
            <div class="field">
              <label>背面（汉字 / 英文单词 / 答案）</label>
              <input id="cardAnswer" required placeholder="如：锐不可当" />
            </div>
            <div class="field">
              <label>释义或例句（可选）</label>
              <input id="cardExtra" placeholder="如：形容勇往直前的气势" />
            </div>
            <button class="btn btn-primary" type="submit" style="width:100%;" ${nodes.length === 0 ? 'disabled' : ''}>添加卡片</button>
          </form>
        </div>

        <div style="padding:14px;background:var(--bg-paper);border-radius:12px;border:1px solid var(--border);">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;flex-wrap:wrap;">
            <div style="font-weight:600;font-size:14px;">JSON / CSV 批量导入（带稳定 ID 预览与提交）</div>
            <button class="btn btn-soft" id="exportTemplateBtn" type="button" style="min-height:30px;font-size:12px;">导出稳定 ID 模板</button>
          </div>
          <p style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
            带 <code>itemId</code> 的行按 ID 更新（改错字保留孩子进度）；不带 ID 按 <code>nodeId + businessKey</code> 识别新增或更新。
          </p>
          <textarea id="batchJsonInput" rows="3" style="width:100%;padding:8px;border-radius:8px;border:1px solid var(--border-strong);font-family:monospace;font-size:12px;" placeholder='[{"nodeId":"...","templateType":"word","businessKey":"示例","prompt":{"pinyin":"shì lì"},"answer":{"hanzi":"示例","meaning":"例子"}}]'></textarea>
          <div style="display:flex;gap:8px;margin-top:8px;">
            <button class="btn btn-soft" id="importPreviewBtn" type="button">预览变更</button>
            <button class="btn btn-primary" id="importCommitBtn" type="button">确认批量导入</button>
          </div>
          <div id="importPreviewBox" style="font-size:12.5px;color:var(--text-secondary);margin-top:8px;"></div>
        </div>
      </div>

      <!-- Immediately Visible Readable Card Browser -->
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:12px;flex-wrap:wrap;">
        <h3 id="cardListHeading" style="font-size:15px;margin-right:auto;">卡片列表（${initialCounts.total}）</h3>
        <select id="filterStatusSelect" style="height:36px;padding:0 10px;border-radius:8px;border:1px solid var(--border-strong);background:var(--bg-paper);font-size:13px;">
          <option value="all">全部状态</option>
          <option value="active">仅已上架</option>
          <option value="archived">仅已下架</option>
        </select>
        <select id="filterNodeSelect" style="height:36px;padding:0 10px;border-radius:8px;border:1px solid var(--border-strong);background:var(--bg-paper);font-size:13px;">
          <option value="">全部章节 (${nodes.length})</option>
          ${nodes.map((n) => `<option value="${esc(n.id)}">${esc(n.title)}</option>`).join('')}
        </select>
        <input id="filterCardSearch" type="text" placeholder="搜索词条 / 释义…" style="height:36px;width:200px;padding:0 10px;border-radius:8px;border:1px solid var(--border-strong);background:var(--bg-paper);font-size:13px;" />
      </div>
      <div id="cardListContainer"></div>
      </div>
    `;

    $('closeBookModalBtn').addEventListener('click', () => closeBookModal(true));

    function updateBookSummaryCounts() {
      const counts = getCounts();
      const summaryEl = $('bookMetaSummary');
      if (summaryEl) {
        summaryEl.textContent = `共 ${nodes.length} 个章节 · 已上架：${counts.active} 张${counts.archived > 0 ? ` · 已下架：${counts.archived} 张` : ''}`;
      }
      tb.cardCount = counts.active;
      const bookInList = state.books.find((b) => b.id === tb.id);
      if (bookInList) {
        bookInList.cardCount = counts.active;
        renderBookList();
      }
    }

    async function setCardArchived(card, nextArchived) {
      const res = await apiFetch(`/api/v1/admin/content/textbooks/${encodeURIComponent(tb.id)}/cards/${encodeURIComponent(card.id)}/status`, {
        method: 'POST',
        body: { archived: nextArchived },
      });
      card.archived = Boolean(res.archived);
      updateBookSummaryCounts();
      renderCardRows();
      return res;
    }

    async function publishCurrentTextbook() {
      const res = await apiFetch(`/api/v1/admin/content/textbooks/${encodeURIComponent(tb.id)}/publish`, { method: 'POST' });
      showFlash(`发布成功！版本 v${res.version}，共 ${res.cardCount} 张卡，SHA-256: ${res.sha256.slice(0, 12)}…`);
      closeQuickReview();
      await loadBooks();
    }

    function openQuickReview(initialOptions = {}) {
      closeQuickReview();
      const root = $('quickReviewRoot');
      if (!root) return;

      const qr = {
        nodeId: initialOptions.nodeId ?? $('filterNodeSelect').value ?? '',
        status: initialOptions.status ?? $('filterStatusSelect').value ?? 'all',
        index: 0,
        autoNext: true,
        busy: false,
        sessionChanges: 0,
      };

      const getFiltered = () => allCards.filter((c) => {
        if (qr.nodeId && c.nodeId !== qr.nodeId) return false;
        if (qr.status === 'active' && c.archived) return false;
        if (qr.status === 'archived' && !c.archived) return false;
        return true;
      });

      if (initialOptions.startCardId) {
        const initList = getFiltered();
        const foundIdx = initList.findIndex((c) => c.id === initialOptions.startCardId);
        if (foundIdx >= 0) qr.index = foundIdx;
      }

      async function handleToggle(nextArchived) {
        if (qr.busy) return;
        const list = getFiltered();
        const cur = list[qr.index];
        if (!cur || cur.archived === nextArchived) return;
        qr.busy = true;
        renderModal();
        try {
          await setCardArchived(cur, nextArchived);
          qr.sessionChanges++;
          const nextList = getFiltered();
          if (nextList.length === 0) {
            qr.index = 0;
          } else if (qr.status === 'all') {
            if (qr.autoNext && qr.index < nextList.length - 1) qr.index++;
          } else {
            // Card left the filtered view; clamp so the next card slides into place
            if (qr.index >= nextList.length) qr.index = nextList.length - 1;
          }
        } catch (err) {
          showFlash(err.message, true);
        } finally {
          qr.busy = false;
          renderModal();
        }
      }

      function step(delta) {
        const list = getFiltered();
        if (list.length === 0) return;
        const next = Math.max(0, Math.min(list.length - 1, qr.index + delta));
        if (next !== qr.index) {
          qr.index = next;
          renderModal();
        }
      }

      function onKeyDown(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeQuickReview();
          return;
        }
        const tag = e.target?.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;

        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          step(-1);
        } else if (e.key === 'ArrowRight' || e.key === ' ') {
          e.preventDefault();
          step(1);
        } else if (e.key === 'd' || e.key === 'D' || e.key === 'Backspace') {
          e.preventDefault();
          handleToggle(true);
        } else if (e.key === 'u' || e.key === 'U') {
          e.preventDefault();
          handleToggle(false);
        }
      }

      document.addEventListener('keydown', onKeyDown);
      quickReviewCleanup = () => {
        document.removeEventListener('keydown', onKeyDown);
      };

      function renderModal() {
        const list = getFiltered();
        if (qr.index >= list.length) qr.index = Math.max(0, list.length - 1);
        const cur = list[qr.index] || null;
        const counts = getCounts();
        const pct = list.length > 0 ? Math.round(((qr.index + 1) / list.length) * 100) : 0;

        root.innerHTML = `
          <div class="review-modal-backdrop" id="qrBackdrop" role="dialog" aria-modal="true" aria-label="快速过卡">
            <div class="review-modal">
              <div class="review-modal-header">
                <div>
                  <div class="review-modal-title">快速过卡 · ${esc(tb.title)}</div>
                  <div class="review-modal-sub">
                    已上架 ${counts.active} 张 · 已下架 ${counts.archived} 张${qr.sessionChanges > 0 ? ` · 本次已调整 ${qr.sessionChanges} 张（发布后同步到学生端）` : ''}
                  </div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <button class="btn ${qr.sessionChanges > 0 ? 'btn-good' : 'btn-soft'}" id="qrPublishBtn" type="button" style="min-height:34px;padding:0 12px;font-size:13px;" ${counts.active === 0 || qr.busy ? 'disabled' : ''}>
                    发布新版本 (v${tb.publishedVersion + 1})
                  </button>
                  <button class="btn btn-soft" id="qrCloseBtn" type="button" style="min-height:34px;padding:0 12px;font-size:13px;">关闭</button>
                </div>
              </div>

              <div class="review-modal-toolbar">
                <select id="qrNodeSelect" class="review-modal-select" aria-label="按章节筛选">
                  <option value="">全部章节 (${nodes.length})</option>
                  ${nodes.map((n) => `<option value="${esc(n.id)}" ${qr.nodeId === n.id ? 'selected' : ''}>${esc(n.title)}</option>`).join('')}
                </select>
                <select id="qrStatusSelect" class="review-modal-select" aria-label="按状态筛选">
                  <option value="all" ${qr.status === 'all' ? 'selected' : ''}>全部卡片 (${allCards.length})</option>
                  <option value="active" ${qr.status === 'active' ? 'selected' : ''}>仅已上架 (${counts.active})</option>
                  <option value="archived" ${qr.status === 'archived' ? 'selected' : ''}>仅已下架 (${counts.archived})</option>
                </select>
                <div style="margin-left:auto;display:flex;align-items:center;gap:6px;font-size:13px;color:var(--text-secondary);">
                  ${list.length > 0 ? `
                    <span>第</span>
                    <input id="qrJumpInput" class="review-jump-input" type="number" min="1" max="${list.length}" value="${qr.index + 1}" aria-label="跳转到第几张" />
                    <span>/ ${list.length} 张</span>
                  ` : '<span>0 / 0 张</span>'}
                </div>
              </div>

              <div class="review-progress-track">
                <div class="review-progress-fill" style="width:${pct}%;"></div>
              </div>

              <div class="review-modal-body">
                ${cur
                  ? renderQuickCardDetail(cur, nodeMap.get(cur.nodeId) || '')
                  : `<div class="review-card-sheet" style="align-items:center;justify-content:center;text-align:center;">
                      <div style="font-size:16px;font-weight:600;color:var(--text-primary);">当前筛选条件下没有卡片</div>
                      <div style="font-size:13.5px;color:var(--text-secondary);">可切换上方章节或状态筛选继续查看。</div>
                    </div>`}
              </div>

              <div class="review-modal-footer">
                <div class="review-modal-actions">
                  <button class="btn btn-soft" id="qrPrevBtn" type="button" ${!cur || qr.index <= 0 || qr.busy ? 'disabled' : ''}>← 上一张</button>
                  <div class="review-modal-actions-center">
                    ${cur ? (cur.archived
                      ? `<button class="btn btn-good" id="qrUnarchiveBtn" type="button" ${qr.busy ? 'disabled' : ''}>重新上架</button>`
                      : `<button class="btn btn-danger-soft" id="qrArchiveBtn" type="button" ${qr.busy ? 'disabled' : ''}>下架此卡</button>`
                    ) : ''}
                    <button class="btn btn-primary" id="qrNextBtn" type="button" ${!cur || qr.index >= list.length - 1 || qr.busy ? 'disabled' : ''}>
                      ${cur && !cur.archived ? '保留 · 下一张 →' : '下一张 →'}
                    </button>
                  </div>
                </div>
                <div class="review-modal-hints">
                  <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:var(--text-secondary);">
                    <input id="qrAutoNextCheck" type="checkbox" ${qr.autoNext ? 'checked' : ''} style="width:15px;height:15px;" />
                    <span>上下架后自动下一张</span>
                  </label>
                  <span>快捷键：← / → 切卡 · Space 下一张 · D 下架 · U 上架 · Esc 关闭</span>
                </div>
              </div>
            </div>
          </div>
        `;

        $('qrBackdrop').addEventListener('click', (e) => {
          if (e.target === $('qrBackdrop')) closeQuickReview();
        });
        $('qrCloseBtn').addEventListener('click', closeQuickReview);
        $('qrPublishBtn').addEventListener('click', async () => {
          try {
            await publishCurrentTextbook();
          } catch (err) {
            showFlash(err.message, true);
          }
        });
        $('qrNodeSelect').addEventListener('change', (e) => {
          qr.nodeId = e.target.value;
          qr.index = 0;
          renderModal();
        });
        $('qrStatusSelect').addEventListener('change', (e) => {
          qr.status = e.target.value;
          qr.index = 0;
          renderModal();
        });
        const jumpInput = $('qrJumpInput');
        if (jumpInput) {
          jumpInput.addEventListener('change', () => {
            const target = Number(jumpInput.value);
            if (!Number.isFinite(target)) return;
            qr.index = Math.max(0, Math.min(list.length - 1, Math.floor(target) - 1));
            renderModal();
          });
        }
        $('qrPrevBtn').addEventListener('click', () => step(-1));
        $('qrNextBtn').addEventListener('click', () => step(1));
        const archiveBtn = $('qrArchiveBtn');
        if (archiveBtn) archiveBtn.addEventListener('click', () => handleToggle(true));
        const unarchiveBtn = $('qrUnarchiveBtn');
        if (unarchiveBtn) unarchiveBtn.addEventListener('click', () => handleToggle(false));
        $('qrAutoNextCheck').addEventListener('change', (e) => {
          qr.autoNext = e.target.checked;
        });
      }

      renderModal();
      syncBodyScrollLock();
    }

    function renderCardRows() {
      const nodeFilter = $('filterNodeSelect').value;
      const statusFilter = $('filterStatusSelect').value;
      const kw = $('filterCardSearch').value.trim().toLowerCase();
      const filtered = allCards.filter((c) => {
        if (nodeFilter && c.nodeId !== nodeFilter) return false;
        if (statusFilter === 'active' && c.archived) return false;
        if (statusFilter === 'archived' && !c.archived) return false;
        if (!kw) return true;
        const r = formatCardReadable(c);
        return (r.head + ' ' + r.sub + ' ' + c.id).toLowerCase().includes(kw);
      });
      const counts = getCounts();
      $('cardListHeading').textContent = `卡片列表（显示 ${filtered.length} / 共 ${counts.total}，已上架 ${counts.active}）`;
      const container = $('cardListContainer');
      if (filtered.length === 0) {
        container.innerHTML = '<p style="color:var(--text-secondary);font-size:13.5px;padding:12px 0;">暂无匹配卡片。</p>';
        return;
      }
      container.innerHTML = filtered.map((c, idx) => {
        const r = formatCardReadable(c);
        const unitName = nodeMap.get(c.nodeId) || '';
        return `
          <div class="list-item ${c.archived ? 'card-archived' : ''}">
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="font-weight:600;font-size:14.5px;color:var(--text-primary);">
                  <span style="color:var(--text-muted);font-weight:500;margin-right:6px;">#${idx + 1}</span>${esc(r.head)}
                </span>
                <span class="badge ${c.archived ? 'badge-archived' : 'badge-good'}">${c.archived ? '已下架' : '已上架'}</span>
              </div>
              ${r.sub ? `<div style="font-size:13px;color:var(--text-secondary);margin-top:4px;line-height:1.5;">${esc(r.sub)}</div>` : ''}
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex-shrink:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
                ${unitName ? `<span class="badge badge-neutral">${esc(unitName)}</span>` : ''}
                <button class="btn btn-soft" type="button" data-card-review="${esc(c.id)}" style="min-height:28px;padding:0 10px;font-size:12px;">过卡</button>
                <button class="btn ${c.archived ? 'btn-good' : 'btn-danger-soft'}" type="button" data-card-toggle="${esc(c.id)}" style="min-height:28px;padding:0 10px;font-size:12px;">
                  ${c.archived ? '上架' : '下架'}
                </button>
              </div>
              <span style="font-size:11px;color:var(--text-muted);">${esc(c.templateType)} · ${esc(c.id)}</span>
            </div>
          </div>
        `;
      }).join('');

      container.querySelectorAll('[data-card-review]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openQuickReview({
            nodeId: $('filterNodeSelect').value,
            status: $('filterStatusSelect').value,
            startCardId: btn.dataset.cardReview,
          });
        });
      });

      container.querySelectorAll('[data-card-toggle]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const card = allCards.find((item) => item.id === btn.dataset.cardToggle);
          if (!card) return;
          btn.disabled = true;
          try {
            const nextArchived = !card.archived;
            await setCardArchived(card, nextArchived);
            showFlash(nextArchived ? '已下架该卡片（发布新版本后同步到学生端）' : '已重新上架该卡片（发布新版本后同步到学生端）');
          } catch (err) {
            btn.disabled = false;
            showFlash(err.message, true);
          }
        });
      });
    }
    applyChapterFilter = () => {
      const chapter = state.contentRoute.book === tb.id ? state.contentRoute.chapter : '';
      $('filterNodeSelect').value = nodes.some((node) => node.id === chapter) ? chapter : '';
      renderCardRows();
    };
    applyChapterFilter();

    $('quickReviewBtn').addEventListener('click', () => {
      openQuickReview({
        nodeId: $('filterNodeSelect').value,
        status: $('filterStatusSelect').value,
      });
    });
    $('filterStatusSelect').addEventListener('change', renderCardRows);
    $('filterNodeSelect').addEventListener('change', (e) => {
      navigateAdmin('content', { ...state.contentRoute, book: tb.id, chapter: e.target.value });
    });
    $('filterCardSearch').addEventListener('input', renderCardRows);
    $('toggleEditToolsBtn').addEventListener('click', () => $('editToolsPanel').classList.toggle('hidden'));

    const titleViewRow = $('titleViewRow');
    const editTitleForm = $('editTitleForm');
    const editTitleInput = $('editTitleInput');
    $('editTitleBtn').addEventListener('click', () => {
      titleViewRow.classList.add('hidden');
      editTitleForm.classList.remove('hidden');
      editTitleInput.value = tb.title;
      editTitleInput.focus();
      editTitleInput.select();
    });
    const cancelTitleEdit = () => {
      editTitleForm.classList.add('hidden');
      titleViewRow.classList.remove('hidden');
    };
    $('cancelEditTitleBtn').addEventListener('click', cancelTitleEdit);
    editTitleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') cancelTitleEdit();
    });
    editTitleForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nextTitle = editTitleInput.value.trim();
      if (!nextTitle) {
        showFlash('教材标题不能为空', true);
        return;
      }
      if (nextTitle === tb.title) {
        cancelTitleEdit();
        return;
      }
      try {
        await apiFetch('/api/v1/admin/content/textbooks', {
          method: 'POST',
          body: {
            id: tb.id,
            subjectId: tb.subjectId,
            stage: tb.stage,
            gradeLabel: tb.gradeLabel || '',
            publisher: tb.publisher || '',
            title: nextTitle,
            description: tb.description || '',
          },
        });
        showFlash(`已更新教材标题为《${nextTitle}》`);
        await loadBooks();
      } catch (err) {
        showFlash(err.message, true);
      }
    });

    $('toggleStatusBtn').addEventListener('click', async () => {
      const nextStatus = isArchived ? 'published' : 'archived';
      const actionLabel = isArchived ? '重新上架' : '下架';
      if (!isArchived && !window.confirm(`确认下架《${tb.title}》？\n下架后学生端下次同步将自动隐藏该教材（已学记录保留），随时可重新上架。`)) {
        return;
      }
      try {
        await apiFetch(`/api/v1/admin/content/textbooks/${encodeURIComponent(tb.id)}/status`, {
          method: 'POST',
          body: { status: nextStatus },
        });
        showFlash(`已${actionLabel}《${tb.title}》`);
        await loadBooks();
      } catch (err) {
        showFlash(err.message, true);
      }
    });

    $('exportTemplateBtn').addEventListener('click', () => {
      const tpl = allCards.filter((c) => !c.archived).map((c) => ({
        itemId: c.itemId,
        cardId: c.id,
        nodeId: c.nodeId,
        templateType: c.templateType,
        businessKey: (d.items || []).find((i) => i.id === c.itemId)?.businessKey || '',
        prompt: c.prompt,
        answer: c.answer,
      }));
      $('batchJsonInput').value = JSON.stringify(tpl, null, 2);
      showFlash('已将当前教材的稳定 ID 模板填充到批量导入框，修改后可预览导入');
    });

    function parseBatchInput(rawText) {
      const trimmed = rawText.trim();
      if (trimmed.startsWith('[')) return JSON.parse(trimmed);
      // CSV support: header row itemId,cardId,nodeId,templateType,businessKey,front,back,extra
      const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length < 2) throw new Error('请输入 JSON 数组或带表头的 CSV 内容');
      const headers = lines[0].split(',').map((h) => h.trim());
      const defaultNodeId = nodes[0]?.id || '';
      return lines.slice(1).map((line) => {
        const cols = line.split(',').map((c) => c.trim());
        const row = Object.fromEntries(headers.map((h, i) => [h, cols[i] || '']));
        const tmpl = row.templateType || 'word';
        const prompt = tmpl === 'english'
          ? { zh: row.front, meta: tb.title }
          : tmpl === 'qa'
            ? { question: row.front, hint: '', meta: tb.title }
            : { pinyin: row.front, hint: '想一想这个词怎么写、是什么意思', meta: tb.title };
        const answer = tmpl === 'english'
          ? { word: row.back, phonetic: '', pos: '', example: row.extra || '' }
          : tmpl === 'qa'
            ? { answer: row.extra ? `${row.back}\n${row.extra}` : row.back }
            : { hanzi: row.back, meaning: row.extra || row.back, example: '' };
        return {
          itemId: row.itemId || '',
          cardId: row.cardId || '',
          nodeId: row.nodeId || defaultNodeId,
          templateType: tmpl,
          businessKey: row.businessKey || row.back,
          prompt,
          answer,
        };
      });
    }

    async function runBatchImport(dryRun) {
      try {
        const items = parseBatchInput($('batchJsonInput').value);
        const res = await apiFetch(`/api/v1/admin/content/textbooks/${encodeURIComponent(tb.id)}/import`, {
          method: 'POST',
          body: { dryRun, items },
        });
        if (dryRun) {
          $('importPreviewBox').textContent = `预览结果：将新增 ${res.creates} 条，更新 ${res.updates} 条（保留原稳定卡片 ID）。`;
        } else {
          showFlash(`批量导入成功：新增 ${res.creates} 条，更新 ${res.updates} 条`);
          await loadDraft(tb.id);
        }
      } catch (err) {
        showFlash(err.message, true);
      }
    }
    $('importPreviewBtn').addEventListener('click', () => runBatchImport(true));
    $('importCommitBtn').addEventListener('click', () => runBatchImport(false));

    $('publishBtn').addEventListener('click', async () => {
      try {
        await publishCurrentTextbook();
      } catch (err) {
        showFlash(err.message, true);
      }
    });

    $('addNodeForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiFetch(`/api/v1/admin/content/textbooks/${encodeURIComponent(tb.id)}/nodes`, {
          method: 'POST',
          body: { title: $('nodeTitle').value.trim(), sortOrder: nodes.length + 1 },
        });
        showFlash('已添加目录节点');
        await loadDraft(tb.id);
      } catch (err) {
        showFlash(err.message, true);
      }
    });

    $('addCardForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const tmpl = $('cardTemplate').value;
      const pText = $('cardPrompt').value.trim();
      const aText = $('cardAnswer').value.trim();
      const exText = $('cardExtra').value.trim();
      let prompt = {};
      let answer = {};
      if (tmpl === 'word') {
        prompt = { pinyin: pText, hint: '想一想这个词怎么写、是什么意思', meta: tb.title };
        answer = { hanzi: aText, meaning: exText || aText, example: '' };
      } else if (tmpl === 'english') {
        prompt = { zh: pText, meta: tb.title };
        answer = { word: aText, phonetic: '', pos: '', example: exText };
      } else {
        prompt = { question: pText, hint: '', meta: tb.title };
        answer = { answer: exText ? `${aText}\n${exText}` : aText };
      }
      try {
        await apiFetch(`/api/v1/admin/content/textbooks/${encodeURIComponent(tb.id)}/items`, {
          method: 'POST',
          body: {
            nodeId: $('cardNodeId').value,
            templateType: tmpl,
            businessKey: aText,
            cards: [{ prompt, answer }],
          },
        });
        showFlash('已保存卡片到草稿，记得点击「发布新版本」让 Pad 同步');
        await loadDraft(tb.id);
      } catch (err) {
        showFlash(err.message, true);
      }
    });
  }

  async function loadFeedback() {
    const data = await apiFetch('/api/v1/admin/content/feedback');
    state.feedback = data.feedback || [];
    const el = $('feedbackList');
    if (state.feedback.length === 0) {
      el.innerHTML = '<p style="color:var(--text-secondary);font-size:13.5px;">暂无孩子提交的标疑反馈。</p>';
      return;
    }
    el.innerHTML = state.feedback.map((f) => `
      <div class="list-item">
        <div>
          <div style="font-weight:600;">${esc(f.category)} <span class="badge badge-neutral">${esc(f.cardId)}</span></div>
          <div style="font-size:13px;color:var(--text-secondary);margin-top:4px;">${esc(f.note || '无补充说明')}</div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${esc(f.createdAt)} · 状态：${esc(f.status)}</div>
        </div>
        ${f.status === 'open' ? `
          <div style="display:flex;gap:8px;">
            <button class="btn btn-good" data-fb-resolve="${esc(f.id)}" data-status="resolved" type="button" style="min-height:34px;font-size:13px;">已解决</button>
            <button class="btn btn-soft" data-fb-resolve="${esc(f.id)}" data-status="dismissed" type="button" style="min-height:34px;font-size:13px;">忽略</button>
          </div>
        ` : `<span class="badge badge-good">${esc(f.status)}</span>`}
      </div>
    `).join('');
    el.querySelectorAll('[data-fb-resolve]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiFetch(`/api/v1/admin/content/feedback/${encodeURIComponent(btn.dataset.fbResolve)}/resolve`, {
            method: 'POST',
            body: { status: btn.dataset.status },
          });
          showFlash('已更新反馈状态');
          await loadFeedback();
        } catch (err) {
          showFlash(err.message, true);
        }
      });
    });
  }

  async function loadRewards() {
    state.rewardsOverview = await apiFetch('/api/v1/admin/rewards/overview');
    const reds = state.rewardsOverview.redemptions || [];
    const rws = state.rewardsOverview.rewards || [];

    $('redemptionList').innerHTML = reds.length === 0
      ? '<p style="color:var(--text-secondary);font-size:13.5px;">暂无兑换申请。</p>'
      : reds.map((r) => `
        <div class="list-item">
          <div>
            <div style="font-weight:600;">${esc(r.rewardTitle)} <span class="badge badge-neutral">-${r.cost} 分</span></div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${esc(r.createdAt)} · 状态：${esc(r.status)}</div>
          </div>
          ${r.status === 'pending' ? `
            <div style="display:flex;gap:8px;">
              <button class="btn btn-good" data-rd-id="${esc(r.id)}" data-status="fulfilled" type="button" style="min-height:34px;font-size:13px;">确认核销</button>
              <button class="btn btn-soft" data-rd-id="${esc(r.id)}" data-status="rejected" type="button" style="min-height:34px;font-size:13px;">退回返分</button>
            </div>
          ` : `<span class="badge ${r.status === 'fulfilled' ? 'badge-good' : 'badge-neutral'}">${esc(r.status)}</span>`}
        </div>
      `).join('');

    $('redemptionList').querySelectorAll('[data-rd-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiFetch(`/api/v1/admin/rewards/redemptions/${encodeURIComponent(btn.dataset.rdId)}/decide`, {
            method: 'POST',
            body: { status: btn.dataset.status },
          });
          showFlash(btn.dataset.status === 'fulfilled' ? '已确认核销奖励' : '已退回申请并原路返还积分');
          await loadRewards();
        } catch (err) {
          showFlash(err.message, true);
        }
      });
    });

    $('rewardCatalogList').innerHTML = rws.map((r) => `
      <div class="list-item">
        <div>
          <div style="font-weight:600;">${esc(r.title)}</div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">${esc(r.limitLabel)} · ${r.active ? '已上架' : '已下架'}</div>
        </div>
        <span class="badge badge-neutral">${r.cost} 分</span>
      </div>
    `).join('');
  }

  function formatDurationZh(ms) {
    if (!ms || ms <= 0) return '0 分钟';
    if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))} 秒`;
    const mins = Math.round(ms / 60000);
    if (mins < 60) return `${mins} 分钟`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  }

  async function loadWeeklyReport() {
    const rep = await apiFetch('/api/v1/admin/reports/weekly');
    const daily = rep.daily || [];
    const weak = rep.weakCards || [];
    const dist = rep.boxDistribution || {};
    const totalDurationMs = rep.totalDurationMs ?? 0;
    const avgCardMs = rep.avgCardMs ?? 0;
    const rapidGoodCount = rep.rapidGoodCount ?? 0;
    const avgLabel = avgCardMs > 0 ? `单卡均耗 ${(avgCardMs / 1000).toFixed(1)} 秒` : '暂无计时样本';
    $('reportContainer').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px;flex-wrap:wrap;gap:12px;">
        <div>
          <h2 style="font-size:20px;">最近 7 天学情周报</h2>
          <p style="font-size:13px;color:var(--text-secondary);margin-top:4px;">统计区间：${esc(rep.startDate || '-')} 至 ${esc(rep.endDate || '-')}</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          ${rapidGoodCount > 0 ? `<span class="badge" style="background:var(--state-fuzzy-bg);color:var(--state-fuzzy);">新卡疑似秒点：${rapidGoodCount} 次</span>` : ''}
          <span class="badge badge-good">当前积分余额：${rep.pointsBalance ?? 0} 分</span>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin-bottom:20px;">
        <div style="padding:16px;background:var(--bg-paper);border-radius:12px;border:1px solid var(--border);">
          <div style="font-size:12.5px;color:var(--text-secondary);">本周有效复习天数</div>
          <div style="font-size:28px;font-weight:700;margin-top:4px;">${rep.daysReviewed ?? 0} / 7 天</div>
        </div>
        <div style="padding:16px;background:var(--bg-paper);border-radius:12px;border:1px solid var(--border);">
          <div style="font-size:12.5px;color:var(--text-secondary);">7 天总完成卡片</div>
          <div style="font-size:28px;font-weight:700;margin-top:4px;">${rep.totalReviews ?? 0} 张</div>
        </div>
        <div style="padding:16px;background:var(--bg-paper);border-radius:12px;border:1px solid var(--border);">
          <div style="font-size:12.5px;color:var(--text-secondary);">7 天有效学习时长</div>
          <div style="font-size:28px;font-weight:700;margin-top:4px;color:var(--state-good);">${esc(formatDurationZh(totalDurationMs))}</div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">${esc(avgLabel)}</div>
        </div>
        <div style="padding:16px;background:var(--bg-paper);border-radius:12px;border:1px solid var(--border);">
          <div style="font-size:12.5px;color:var(--text-secondary);">档位掌握分布（1~5 档）</div>
          <div style="font-size:13.5px;font-weight:600;margin-top:10px;line-height:1.6;">
            1档:${dist['1'] || 0} · 2档:${dist['2'] || 0} · 3档:${dist['3'] || 0} · 4档:${dist['4'] || 0} · 5档:${dist['5'] || 0}
          </div>
        </div>
      </div>

      <h3 style="font-size:15px;margin-bottom:10px;">每日复习明细</h3>
      <div style="margin-bottom:20px;">
        ${daily.map((d) => `
          <div class="list-item" style="gap:10px;flex-wrap:wrap;">
            <span style="font-weight:600;">${esc(d.date)}</span>
            <span style="font-size:13px;color:var(--text-secondary);margin-left:auto;">
              共 ${d.total} 张（记得 ${d.good} · 模糊 ${d.fuzzy} · 忘了 ${d.forgot}）
              ${d.durationMs > 0 ? ` · <strong style="color:var(--text-primary);">${esc(formatDurationZh(d.durationMs))}</strong>` : ''}
              ${d.rapidGood > 0 ? ` · <span style="color:var(--state-fuzzy);font-weight:600;">疑似秒点 ${d.rapidGood}</span>` : ''}
            </span>
          </div>
        `).join('')}
      </div>

      <h3 style="font-size:15px;margin-bottom:10px;">近 30 天高频错词（需重点巩固）</h3>
      <div>
        ${weak.length === 0 ? '<p style="color:var(--text-secondary);font-size:13.5px;">近 30 天暂无高频错词记录。</p>' : weak.map((w) => `
          <div class="list-item">
            <div>
              <div style="font-weight:600;font-size:14px;">${esc(JSON.stringify(w.prompt))}</div>
              <div style="font-size:12.5px;color:var(--text-secondary);margin-top:3px;">${esc(JSON.stringify(w.answer))}</div>
            </div>
            <span class="badge badge-neutral">忘了 ${w.forgotCount} 次</span>
          </div>
        `).join('')}
      </div>
    `;
  }

  function formatUnixTimeZh(unixSec) {
    if (!unixSec || unixSec <= 0) return '暂无';
    const d = new Date(unixSec * 1000);
    if (Number.isNaN(d.getTime())) return '暂无';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function tutorModeBadge(mode) {
    const label = aiModes[mode] || mode || '启发引导';
    const cls = mode === 'explain' ? 'badge-explain' : mode === 'chat' ? 'badge-chat' : 'badge-socratic';
    return `<span class="badge ${cls}">${esc(label)}</span>`;
  }

  function formatTokensShort(n) {
    const val = Number(n || 0);
    if (val <= 0) return '0';
    if (val >= 1000000) return `${(val / 1000000).toFixed(2)}M`;
    if (val >= 1000) return `${(val / 1000).toFixed(1)}k`;
    return String(val);
  }

  function renderTutorStudents() {
    const tl = state.tutorLogs;
    const summary = tl.summary || {};
    const metricsEl = $('tutorSummaryMetrics');
    metricsEl.innerHTML = `
      <div class="tutor-metric-box">
        <div class="tutor-metric-label">学生 / 账号数</div>
        <div class="tutor-metric-value">${summary.totalAccounts ?? 0}</div>
      </div>
      <div class="tutor-metric-box">
        <div class="tutor-metric-label">已使用答疑人数</div>
        <div class="tutor-metric-value" style="color:var(--subject-chinese);">${summary.activeAccounts ?? 0}</div>
      </div>
      <div class="tutor-metric-box">
        <div class="tutor-metric-label">累计答疑会话</div>
        <div class="tutor-metric-value">${summary.totalSessions ?? 0}</div>
      </div>
      <div class="tutor-metric-box">
        <div class="tutor-metric-label">近 7 天提问次数</div>
        <div class="tutor-metric-value" style="color:var(--state-good);">${summary.recent7dQuestions ?? 0}</div>
      </div>
      <div class="tutor-metric-box">
        <div class="tutor-metric-label">累计 Token 消耗</div>
        <div class="tutor-metric-value">${esc(formatTokensShort(summary.totalTokens))}</div>
        ${(summary.recent7dTokens ?? 0) > 0 ? `<div class="tutor-muted-text">近 7 天 ${esc(formatTokensShort(summary.recent7dTokens))}</div>` : ''}
      </div>
    `;

    const gridEl = $('tutorStudentCards');
    const allCard = `
      <button type="button" class="tutor-student-card ${tl.selectedUserId === '' ? 'active' : ''}" data-tutor-student="">
        <div class="tutor-student-title">
          <span>全部学生</span>
          <span class="badge badge-neutral">${summary.totalSessions ?? 0} 会话</span>
        </div>
        <div class="tutor-student-stats">
          累计提问 ${summary.totalQuestions ?? 0} 次 · 近 7 天 ${summary.recent7dQuestions ?? 0} 次
        </div>
        <div class="tutor-student-modes">点击查看全部账号的答疑记录</div>
      </button>
    `;

    const studentCards = (tl.students || []).map((st) => {
      const modes = st.modeCounts || {};
      const feedbackParts = [];
      if (st.helpfulCount > 0) feedbackParts.push(`有帮助 ${st.helpfulCount}`);
      if (st.unhelpfulCount > 0) feedbackParts.push(`需改进 ${st.unhelpfulCount}`);
      return `
        <button type="button" class="tutor-student-card ${tl.selectedUserId === st.userId ? 'active' : ''}" data-tutor-student="${esc(st.userId)}">
          <div class="tutor-student-title">
            <span>${esc(st.label)}</span>
            <span class="badge ${st.role === 'parent' ? 'badge-chinese' : 'badge-good'}">${st.role === 'parent' ? '家长' : '学生'}</span>
          </div>
          <div class="tutor-student-stats">
            会话 ${st.totalSessions} 次 · 提问 ${st.totalQuestions} 次（近 7 天 ${st.recent7dQuestions} 次）
          </div>
          <div class="tutor-student-modes">
            <span>最近活跃：${esc(formatUnixTimeZh(st.lastActiveAt))}</span>
            ${st.totalTokens > 0 ? `<span>· 消耗 ${esc(formatTokensShort(st.totalTokens))} tokens</span>` : ''}
          </div>
          <div class="tutor-student-modes">
            <span>启发 ${modes.socratic || 0}</span>
            <span>· 精讲 ${modes.explain || 0}</span>
            <span>· 聊天 ${modes.chat || 0}</span>
            ${feedbackParts.length ? `<span>· ${esc(feedbackParts.join(' / '))}</span>` : ''}
          </div>
        </button>
      `;
    }).join('');

    gridEl.innerHTML = allCard + studentCards;
    gridEl.querySelectorAll('[data-tutor-student]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextUid = btn.dataset.tutorStudent || '';
        if (state.tutorLogs.selectedUserId === nextUid) return;
        state.tutorLogs.selectedUserId = nextUid;
        state.tutorLogs.selectedSessionId = '';
        state.tutorLogs.sessionDetail = null;
        renderTutorStudents();
        loadTutorSessions(false).catch((err) => showFlash(err.message, true));
      });
    });
  }

  function renderTutorSessionList() {
    const tl = state.tutorLogs;
    $('tutorSessionCount').textContent = `共 ${tl.totalSessions} 条会话`;
    const listEl = $('tutorSessionList');
    if (!tl.sessions.length) {
      listEl.innerHTML = '<div class="tutor-empty-state" style="padding:28px 12px;">当前筛选条件下暂无答疑会话。</div>';
    } else {
      listEl.innerHTML = tl.sessions.map((s) => `
        <button type="button" class="tutor-session-item ${tl.selectedSessionId === s.id ? 'active' : ''} ${s.deleted ? 'is-deleted' : ''}" data-tutor-session="${esc(s.id)}">
          <div class="tutor-session-head">
            <div class="tutor-session-title">${esc(s.title || '未命名答疑')}</div>
            <div style="display:flex;gap:4px;flex-shrink:0;align-items:center;">
              ${tutorModeBadge(s.mode)}
              ${s.deleted ? '<span class="badge badge-deleted">已删除</span>' : ''}
            </div>
          </div>
          ${s.firstQuestionPreview ? `<div class="tutor-session-preview">${esc(s.firstQuestionPreview)}</div>` : ''}
          <div class="tutor-session-meta">
            ${!tl.selectedUserId ? `<span>${esc(s.userLabel)}</span>` : ''}
            <span>${s.questionCount} 次提问 · ${s.messageCount} 条消息</span>
            ${s.totalTokens > 0 ? `<span>${esc(formatTokensShort(s.totalTokens))} tokens</span>` : ''}
            ${s.imageMessageCount > 0 ? `<span>含图 ${s.imageMessageCount}</span>` : ''}
            ${s.hasSummary ? '<span>有摘要</span>' : ''}
            <span style="margin-left:auto;">${esc(formatUnixTimeZh(s.updatedAt))}</span>
          </div>
        </button>
      `).join('');
      listEl.querySelectorAll('[data-tutor-session]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sid = btn.dataset.tutorSession;
          if (!sid) return;
          loadTutorSessionDetail(sid).catch((err) => showFlash(err.message, true));
        });
      });
    }
    $('tutorLoadMoreWrap').classList.toggle('hidden', tl.sessions.length >= tl.totalSessions);
  }

  function renderTutorSessionDetail() {
    const pane = $('tutorDetailPane');
    const detail = state.tutorLogs.sessionDetail;
    if (!detail || !detail.session) {
      pane.innerHTML = '<div class="tutor-empty-state">请从左侧选择一条答疑会话，查看完整提问与辅导过程。</div>';
      return;
    }
    const sess = detail.session;
    const usage = detail.usage || {};
    const messages = detail.messages || [];
    const userMsgCount = messages.filter((m) => m.role === 'user').length;
    const summaryHTML = detail.summary ? `
      <div class="tutor-summary-box">
        <div class="tutor-summary-title">答疑学习摘要${detail.summaryUpdatedAt ? ` · 更新于 ${esc(formatUnixTimeZh(detail.summaryUpdatedAt))}` : ''}</div>
        <div class="tutor-summary-body">${esc(detail.summary)}</div>
      </div>
    ` : '';

    const messagesHTML = messages.length === 0
      ? '<div class="tutor-empty-state">该会话暂无消息记录。</div>'
      : `<div class="tutor-messages-list">${messages.map((m, idx) => {
        const isUser = m.role === 'user';
        const roleLabel = isUser ? '学生提问' : 'AI 答疑助手';
        const statusBadge = !isUser && m.status && m.status !== 'completed'
          ? `<span class="badge badge-neutral">${esc(m.status === 'cancelled' ? '已取消' : m.status === 'failed' ? '回复失败' : m.status)}</span>`
          : '';
        const feedbackBadge = !isUser && m.feedback === 1
          ? '<span class="badge badge-good">学生标记：有帮助</span>'
          : !isUser && m.feedback === -1
            ? '<span class="badge badge-deleted">学生标记：没帮上</span>'
            : '';
        const metaParts = [];
        if (!isUser && m.totalTokens > 0) {
          metaParts.push(`Token ${formatTokensShort(m.totalTokens)}（入 ${formatTokensShort(m.inputTokens)} / 出 ${formatTokensShort(m.outputTokens)}）`);
        }
        if (!isUser && m.durationMs > 0) {
          metaParts.push(`${(m.durationMs / 1000).toFixed(1)}s`);
        }
        metaParts.push(formatUnixTimeZh(m.createdAt));
        const images = (m.images || []).filter(Boolean);
        const attImages = (m.attachments || []).filter((a) => a && a.url);
        const allMedia = [
          ...images.map((url) => ({ url, alt: '学生上传题目图片' })),
          ...attImages.map((a) => ({ url: a.url, alt: a.kind === 'image' ? '答疑配图' : '答疑附件' })),
        ];
        const mediaHTML = allMedia.length ? `
          <div class="tutor-msg-images">
            ${allMedia.map((img) => `
              <a class="tutor-msg-thumb" href="${esc(img.url)}" target="_blank" rel="noopener noreferrer" title="点击在新窗口查看大图">
                <img src="${esc(img.url)}" alt="${esc(img.alt)}" loading="lazy" />
              </a>
            `).join('')}
          </div>
        ` : '';
        return `
          <article class="tutor-msg-card ${isUser ? 'is-user' : 'is-assistant'}">
            <div class="tutor-msg-header">
              <div class="tutor-msg-role">
                <span>#${idx + 1} ${roleLabel}</span>
                ${statusBadge}
                ${feedbackBadge}
              </div>
              <span class="tutor-msg-time">${esc(metaParts.join(' · '))}</span>
            </div>
            ${m.content ? `<div class="tutor-msg-content">${esc(m.content)}</div>` : (allMedia.length ? '<div class="tutor-muted-text">（仅发送图片）</div>' : '')}
            ${mediaHTML}
          </article>
        `;
      }).join('')}</div>`;

    pane.innerHTML = `
      <div class="tutor-detail-header">
        <div class="tutor-detail-title-row">
          <h3 style="font-size:18px;line-height:1.35;">${esc(sess.title || '未命名答疑')}</h3>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            ${tutorModeBadge(sess.mode)}
            ${sess.deleted ? `<span class="badge badge-deleted">学生已删除 · ${esc(formatUnixTimeZh(sess.deletedAt))}</span>` : ''}
          </div>
        </div>
        <div class="tutor-detail-meta">
          <span>账号：<strong>${esc(sess.userLabel)}</strong></span>
          <span>提问 ${userMsgCount} 次 · 共 ${messages.length} 条消息</span>
          ${(usage.totalTokens || 0) > 0 ? `<span>Token 消耗：<strong>${esc(formatTokensShort(usage.totalTokens))}</strong>（输入 ${esc(formatTokensShort(usage.inputTokens))} / 输出 ${esc(formatTokensShort(usage.outputTokens))}）</span>` : ''}
          <span>开始：${esc(formatUnixTimeZh(sess.createdAt))}</span>
          <span>最近更新：${esc(formatUnixTimeZh(sess.updatedAt))}</span>
        </div>
      </div>
      ${summaryHTML}
      ${messagesHTML}
    `;
  }

  async function loadTutorSessionDetail(sessionId) {
    const tl = state.tutorLogs;
    tl.selectedSessionId = sessionId;
    renderTutorSessionList();
    const reqId = ++tl.detailRequest;
    $('tutorDetailPane').innerHTML = '<div class="tutor-empty-state">正在加载答疑过程…</div>';
    const data = await apiFetch(`/api/v1/admin/ai/sessions/${encodeURIComponent(sessionId)}/messages`);
    if (reqId !== state.tutorLogs.detailRequest) return;
    state.tutorLogs.sessionDetail = data;
    renderTutorSessionDetail();
  }

  async function loadTutorSessions(append = false) {
    const tl = state.tutorLogs;
    const reqId = ++tl.listRequest;
    const params = new URLSearchParams();
    if (tl.selectedUserId) params.set('userId', tl.selectedUserId);
    if (tl.mode) params.set('mode', tl.mode);
    if (tl.keyword) params.set('q', tl.keyword);
    if (!tl.includeDeleted) params.set('includeDeleted', '0');
    params.set('limit', '50');
    params.set('offset', append ? String(tl.sessions.length) : '0');

    if (!append) {
      $('tutorSessionList').innerHTML = '<div class="tutor-empty-state" style="padding:28px 12px;">正在加载会话列表…</div>';
    }
    const data = await apiFetch(`/api/v1/admin/ai/sessions?${params.toString()}`);
    if (reqId !== state.tutorLogs.listRequest) return;

    const incoming = data.sessions || [];
    tl.sessions = append ? tl.sessions.concat(incoming) : incoming;
    tl.totalSessions = data.total ?? tl.sessions.length;
    renderTutorSessionList();

    if (!append) {
      if (tl.sessions.length > 0) {
        const keep = tl.sessions.some((s) => s.id === tl.selectedSessionId);
        const targetId = keep ? tl.selectedSessionId : tl.sessions[0].id;
        await loadTutorSessionDetail(targetId);
      } else {
        tl.selectedSessionId = '';
        tl.sessionDetail = null;
        renderTutorSessionDetail();
      }
    }
  }

  async function loadTutorLogs() {
    const tl = state.tutorLogs;
    $('tutorModeFilter').value = tl.mode;
    $('tutorSearchInput').value = tl.keyword;
    $('tutorIncludeDeleted').checked = tl.includeDeleted;
    const data = await apiFetch('/api/v1/admin/ai/students');
    tl.students = data.students || [];
    tl.summary = data.summary || {};
    if (tl.selectedUserId && !tl.students.some((s) => s.userId === tl.selectedUserId)) {
      tl.selectedUserId = '';
    }
    renderTutorStudents();
    await loadTutorSessions(false);
  }

  $('tutorRefreshBtn')?.addEventListener('click', () => {
    loadTutorLogs().catch((err) => showFlash(err.message, true));
  });
  $('tutorModeFilter')?.addEventListener('change', (e) => {
    state.tutorLogs.mode = e.target.value;
    state.tutorLogs.selectedSessionId = '';
    loadTutorSessions(false).catch((err) => showFlash(err.message, true));
  });
  $('tutorIncludeDeleted')?.addEventListener('change', (e) => {
    state.tutorLogs.includeDeleted = e.target.checked;
    state.tutorLogs.selectedSessionId = '';
    loadTutorSessions(false).catch((err) => showFlash(err.message, true));
  });
  $('tutorSearchForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    state.tutorLogs.keyword = $('tutorSearchInput').value.trim();
    state.tutorLogs.selectedSessionId = '';
    loadTutorSessions(false).catch((err) => showFlash(err.message, true));
  });
  $('tutorLoadMoreBtn')?.addEventListener('click', () => {
    loadTutorSessions(true).catch((err) => showFlash(err.message, true));
  });

  async function loadUsers() {
    const data = await apiFetch('/api/v1/admin/users');
    const users = data.users || [];
    const el = $('userList');
    if (users.length === 0) {
      el.innerHTML = '<p style="color:var(--text-secondary);font-size:13.5px;">暂无账号。</p>';
      return;
    }
    el.innerHTML = users.map((u) => {
      const ident = [u.phone, u.email].filter(Boolean).join(' / ') || u.id;
      const isSelf = state.user && u.id === state.user.id;
      const isProtectedAdmin = String(u.email || '').toLowerCase() === 'admin@studynote.me';
      const canResetPhonePwd = !isProtectedAdmin && Boolean(u.phone);
      const nextRole = u.role === 'parent' ? 'student' : 'parent';
      return `
        <div class="list-item">
          <div>
            <div style="font-weight:600;font-size:14.5px;">
              ${esc(ident)}
              <span class="badge ${u.role === 'parent' ? 'badge-chinese' : 'badge-good'}" style="margin-left:6px;">
                ${u.role === 'parent' ? '家长 (parent)' : '学生 (student)'}
              </span>
              ${isSelf ? '<span class="badge badge-neutral" style="margin-left:4px;">当前登录</span>' : ''}
            </div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">
              ID: ${esc(u.id)} · 创建于 ${esc(u.createdAt)}
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            ${canResetPhonePwd ? `
              <button class="btn btn-soft" data-reset-pwd="${esc(u.id)}" data-reset-phone="${esc(u.phone)}" type="button" style="min-height:34px;font-size:13px;">
                重置为手机后6位
              </button>
            ` : ''}
            ${isSelf ? '' : `
              <button class="btn btn-soft" data-role-user="${esc(u.id)}" data-next-role="${nextRole}" type="button" style="min-height:34px;font-size:13px;">
                切换为${nextRole === 'parent' ? '家长' : '学生'}
              </button>
            `}
          </div>
        </div>
      `;
    }).join('');

    el.querySelectorAll('[data-reset-pwd]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const phone = btn.dataset.resetPhone || '';
        if (!window.confirm(`确认将账号 ${phone} 的密码重置为手机号后 6 位？\n（重置后该账号原有登录态将失效）`)) {
          return;
        }
        try {
          await apiFetch(`/api/v1/admin/users/${encodeURIComponent(btn.dataset.resetPwd)}/reset-password`, {
            method: 'POST',
          });
          showFlash(`已将 ${phone} 的密码重置为手机号后 6 位`);
        } catch (err) {
          showFlash(err.message, true);
        }
      });
    });

    el.querySelectorAll('[data-role-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiFetch(`/api/v1/admin/users/${encodeURIComponent(btn.dataset.roleUser)}/role`, {
            method: 'POST',
            body: { role: btn.dataset.nextRole },
          });
          showFlash(`已将角色更新为 ${btn.dataset.nextRole}`);
          await loadUsers();
        } catch (err) {
          showFlash(err.message, true);
        }
      });
    });
  }

  async function loadAndroidReleases() {
    const { enabled, releases } = await apiFetch('/api/v1/admin/android-releases');
    $('androidReleaseFields').disabled = !enabled;
    $('androidReleaseStatus').textContent = enabled ? '' : '服务器尚未启用 Android 上传发布。';
    $('androidReleaseList').innerHTML = releases.length ? releases.map((release, index) => `
      <li>
        <strong>${esc(release.versionName)} · 构建 ${esc(release.versionCode)}</strong>
        ${index === 0 ? ' · 当前下载版本' : ''}
        ${release.publishedAt ? `<div class="muted">${esc(new Date(release.publishedAt).toLocaleString())} · ${esc(release.revision?.slice(0, 12))}</div>` : ''}
        ${release.notes ? `<div>${esc(release.notes)}</div>` : ''}
      </li>`).join('') : '<li>暂无版本</li>';
  }

  $('androidReleaseForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFlash();
    const form = event.currentTarget;
    const body = new FormData(form);
    const fields = $('androidReleaseFields');
    fields.disabled = true;
    const status = $('androidReleaseStatus');
    status.textContent = '正在上传、校验并发布 APK…';
    try {
      const release = await apiFetch('/api/v1/admin/android-releases', { method: 'POST', body });
      form.reset();
      showFlash(`Android ${release.versionName}（${release.versionCode}）已发布，升级方式为提示升级。`);
    } catch (err) {
      showFlash(err.message, true);
    }
    try {
      await loadAndroidReleases();
    } catch (err) {
      status.textContent = err.message;
    }
  });

  async function loadPrivateChatAdmin() {
    $('pcAccessDenied').classList.add('hidden');
    $('pcContent').classList.add('hidden');
    try {
      const [{ rooms }, { portals }] = await Promise.all([
        apiFetch('/api/v1/admin/private-chat/rooms'),
        apiFetch('/api/v1/admin/private-chat/portals'),
      ]);
      $('pcContent').classList.remove('hidden');
      $('pcRoomList').innerHTML = rooms.length ? rooms.map((r) => `
        <div class="card" style="padding:12px;margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong>${esc(r.name || '未命名房间')}</strong>
            <span class="badge ${r.status === 'active' ? 'badge-success' : 'badge-neutral'}">${r.status === 'active' ? '启用' : '停用'}</span>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);margin:6px 0;">
            ID: <code>${esc(r.id)}</code> · 门禁 v${esc(r.gateVersion)}<br/>
            成员: <code>${esc(r.userAId)}</code> / <code>${esc(r.userBId)}</code>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-soft pc-toggle-room" data-id="${esc(r.id)}" data-status="${r.status === 'active' ? 'disabled' : 'active'}" type="button" style="min-height:32px;font-size:12px;">
              ${r.status === 'active' ? '停用房间' : '启用房间'}
            </button>
            <button class="btn btn-soft pc-reset-code" data-id="${esc(r.id)}" type="button" style="min-height:32px;font-size:12px;">重设暗号</button>
          </div>
        </div>
      `).join('') : '<p style="color:var(--text-secondary);">暂无房间</p>';

      $('pcRoomList').querySelectorAll('.pc-toggle-room').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await apiFetch(`/api/v1/admin/private-chat/rooms/${encodeURIComponent(btn.dataset.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ status: btn.dataset.status }),
            });
            showFlash('房间状态已更新，旧授权已失效。');
            await loadPrivateChatAdmin();
          } catch (err) { showFlash(err.message, true); }
        });
      });
      $('pcRoomList').querySelectorAll('.pc-reset-code').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const code = window.prompt('请输入新的彩蛋暗号（至少 2 位，保存后不回显）：');
          if (!code) return;
          try {
            await apiFetch(`/api/v1/admin/private-chat/rooms/${encodeURIComponent(btn.dataset.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ entryCode: code }),
            });
            showFlash('彩蛋暗号已更新，旧授权已立即失效。');
            await loadPrivateChatAdmin();
          } catch (err) { showFlash(err.message, true); }
        });
      });

      $('pcPortalList').innerHTML = portals.length ? portals.map((p) => `
        <div class="card" style="padding:12px;margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong>${esc(p.title || p.themeKey)} (${esc(p.themeKey)})</strong>
            <span class="badge ${p.isActive ? 'badge-success' : 'badge-neutral'}">${p.isActive ? '生效中' : '已停用'}</span>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);margin:4px 0 8px;">
            ${esc(p.subtitle || '')} · 优先级 ${esc(p.priority)} ${p.startMmdd ? `· ${esc(p.startMmdd)} ~ ${esc(p.endMmdd)}` : '· 默认规则'}
          </div>
          <button class="btn btn-soft pc-toggle-portal" data-id="${esc(p.id)}" type="button" style="min-height:30px;font-size:12px;">
            ${p.isActive ? '停用主题' : '启用主题'}
          </button>
        </div>
      `).join('') : '<p style="color:var(--text-secondary);">使用内置默认星空主题</p>';

      $('pcPortalList').querySelectorAll('.pc-toggle-portal').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const item = portals.find((x) => x.id === btn.dataset.id);
          if (!item) return;
          try {
            await apiFetch(`/api/v1/admin/private-chat/portals/${encodeURIComponent(item.id)}`, {
              method: 'PUT',
              body: JSON.stringify({ ...item, isActive: !item.isActive }),
            });
            showFlash('彩蛋主题状态已更新。');
            await loadPrivateChatAdmin();
          } catch (err) { showFlash(err.message, true); }
        });
      });
    } catch (err) {
      $('pcAccessDenied').classList.remove('hidden');
    }
  }

  $('pcCreateRoomForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    clearFlash();
    try {
      await apiFetch('/api/v1/admin/private-chat/rooms', {
        method: 'POST',
        body: JSON.stringify({
          name: $('pcRoomName').value,
          userAId: $('pcUserA').value,
          userBId: $('pcUserB').value,
          entryCode: $('pcEntryCode').value,
        }),
      });
      form.reset();
      showFlash('私密房间已创建。');
      await loadPrivateChatAdmin();
    } catch (err) { showFlash(err.message, true); }
  });

  $('pcCreatePortalForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    clearFlash();
    try {
      await apiFetch('/api/v1/admin/private-chat/portals', {
        method: 'POST',
        body: JSON.stringify({
          themeKey: $('pcThemeKey').value,
          title: $('pcPortalTitle').value,
          subtitle: $('pcPortalSubtitle').value,
          customUrl: $('pcPortalUrl').value,
          startMmdd: $('pcStartMmdd').value,
          endMmdd: $('pcEndMmdd').value,
          isActive: true,
          priority: Number($('pcPriority').value) || 0,
        }),
      });
      form.reset();
      showFlash('彩蛋主题规则已保存。');
      await loadPrivateChatAdmin();
    } catch (err) { showFlash(err.message, true); }
  });

  document.querySelectorAll('.admin-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.activeTab !== btn.dataset.tab) navigateAdmin(btn.dataset.tab);
    });
  });
  window.addEventListener('popstate', restoreAdminRoute);

  async function enterAdmin(token, user) {
    state.token = token;
    state.user = user;
    saveStoredSession(token, user);
    $('userLabel').textContent = `${user.email || user.phone}（家长）`;
    $('loginView').classList.add('hidden');
    $('userBar').classList.remove('hidden');
    await restoreAdminRoute();
  }

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFlash();
    state.apiBase = '';
    try {
      const res = await apiFetch('/api/v1/auth/login', {
        method: 'POST',
        body: { identifier: $('identifier').value.trim(), password: $('password').value },
      });
      if (res.user?.role !== 'parent') {
        throw new Error('该账号不是家长权限（parent），无法进入内容后台');
      }
      await enterAdmin(res.token, res.user);
    } catch (err) {
      showFlash(err.message, true);
    }
  });

  $('logoutBtn').addEventListener('click', async () => {
    closeBookModal(false);
    try { await apiFetch('/api/v1/auth/logout', { method: 'POST' }); } catch {}
    clearStoredSession();
    state.token = '';
    state.user = null;
    state.activeTab = '';
    state.contentRoute = { subject: 'all', book: '', chapter: '' };
    state.books = [];
    state.booksLoaded = false;
    state.selectedId = '';
    state.draft = null;
    state.tutorLogs = createEmptyTutorLogsState();
    draftRequest++;
    for (const id of Object.values(ADMIN_TABS)) $(id).classList.add('hidden');
    $('userBar').classList.add('hidden');
    $('loginView').classList.remove('hidden');
    $('password').value = '';
    showFlash('已安全退出登录');
  });

  if ($('seedBtn')) {
    $('seedBtn').addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/v1/admin/content/seed-demo', { method: 'POST' });
        showFlash(`示例教材已初始化并发布（${res.seeded.length} 本）`);
        await loadBooks();
      } catch (err) {
        showFlash(err.message, true);
      }
    });
  }

  $('toggleCreateBookBtn').addEventListener('click', () => $('createBookForm').classList.toggle('hidden'));
  $('cancelCreateBookBtn')?.addEventListener('click', () => $('createBookForm').classList.add('hidden'));

  $('bookModalBackdrop')?.addEventListener('click', (e) => {
    if (e.target === $('bookModalBackdrop')) closeBookModal(true);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (quickReviewCleanup) return;
    const backdrop = $('bookModalBackdrop');
    if (!backdrop || backdrop.classList.contains('hidden')) return;
    if (document.activeElement?.id === 'editTitleInput') return;
    e.preventDefault();
    closeBookModal(true);
  });

  $('createBookForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/v1/admin/content/textbooks', {
        method: 'POST',
        body: {
          subjectId: $('bookSubject').value,
          stage: $('bookStage').value,
          gradeLabel: $('bookGrade').value.trim(),
          title: $('bookTitle').value.trim(),
        },
      });
      $('createBookForm').classList.add('hidden');
      $('bookTitle').value = '';
      showFlash('已创建教材草稿');
      await loadBooks();
      if (state.activeTab === 'content') {
        const book = state.books.find((item) => item.id === res.id);
        const subject = book && state.contentRoute.subject !== 'all' ? book.subjectId : 'all';
        await navigateAdmin('content', { subject, book: res.id });
      }
    } catch (err) {
      showFlash(err.message, true);
    }
  });

  $('adjustPointsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/v1/admin/rewards/adjust', {
        method: 'POST',
        body: { delta: Number($('adjDelta').value), reason: $('adjReason').value.trim() },
      });
      $('adjReason').value = '';
      showFlash(`积分已更新（变动 ${res.delta > 0 ? '+' : ''}${res.delta}，当前余额 ${res.newBalance} 分）`);
      await loadRewards();
    } catch (err) {
      showFlash(err.message, true);
    }
  });

  $('addRewardForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/admin/rewards/catalog', {
        method: 'POST',
        body: {
          title: $('rwTitle').value.trim(),
          cost: Number($('rwCost').value),
          limitLabel: $('rwLimit').value.trim() || '随时可兑',
          active: true,
        },
      });
      $('rwTitle').value = '';
      showFlash('已添加家庭奖励项');
      await loadRewards();
    } catch (err) {
      showFlash(err.message, true);
    }
  });

  $('createUserForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/v1/admin/users', {
        method: 'POST',
        body: {
          identifier: $('newUserIdentifier').value.trim(),
          password: $('newUserPassword').value,
          role: $('newUserRole').value,
          mustChangePassword: $('newUserMustChange').checked,
        },
      });
      $('newUserIdentifier').value = '';
      $('newUserPassword').value = '';
      $('newUserMustChange').checked = false;
      showFlash(`账号创建成功：${res.identifier}（角色：${res.role}）`);
      await loadUsers();
    } catch (err) {
      showFlash(err.message, true);
    }
  });

  // Auto-restore login session from localStorage on page reload
  (async function restoreSession() {
    const saved = readStoredSession();
    if (!saved || !saved.token) return;
    state.token = saved.token;
    try {
      const me = await apiFetch('/api/v1/me');
      if (me?.role !== 'parent') {
        clearStoredSession();
        state.token = '';
        return;
      }
      await enterAdmin(saved.token, me);
    } catch {
      clearStoredSession();
      state.token = '';
      state.user = null;
    }
  })();
})();
