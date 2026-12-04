(() => {
  // Security: Keep Bearer token strictly in memory (never localStorage).
  const state = {
    apiBase: '',
    token: '',
    user: null,
    books: [],
    selectedId: '',
    draft: null,
  };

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
    if (options.body && typeof options.body !== 'string') {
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

  async function loadBooks() {
    const data = await apiFetch('/api/v1/admin/content/textbooks');
    state.books = data.textbooks || [];
    if (!state.selectedId && state.books.length > 0) {
      state.selectedId = state.books[0].id;
    }
    renderBookList();
    if (state.selectedId) {
      await loadDraft(state.selectedId);
    } else {
      $('editorPane').innerHTML = '<p style="color:var(--text-secondary);">暂无教材，请新建教材或点击右上角「初始化示例教材」。</p>';
    }
  }

  async function loadDraft(id) {
    state.selectedId = id;
    renderBookList();
    state.draft = await apiFetch(`/api/v1/admin/content/textbooks/${encodeURIComponent(id)}`);
    renderDraft();
  }

  function renderBookList() {
    const list = $('bookList');
    if (state.books.length === 0) {
      list.innerHTML = '<div class="card" style="color:var(--text-secondary);font-size:13.5px;">还没有教材草稿。</div>';
      return;
    }
    list.innerHTML = state.books.map((b) => `
      <div class="book-row ${b.id === state.selectedId ? 'selected' : ''}" data-book-id="${esc(b.id)}">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <span class="badge badge-${esc(b.subjectId)}">${esc(stageName(b.stage))} · ${esc(b.gradeLabel || '通用')}</span>
          <span class="badge ${b.publishedVersion > 0 ? 'badge-good' : 'badge-neutral'}">${b.publishedVersion > 0 ? `v${b.publishedVersion} 已发布` : '草稿'}</span>
        </div>
        <div style="font-weight:600;font-size:15px;">${esc(b.title)}</div>
        <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">${b.cardCount} 张有效卡片</div>
      </div>
    `).join('');
    list.querySelectorAll('[data-book-id]').forEach((el) => {
      el.addEventListener('click', () => loadDraft(el.dataset.bookId));
    });
  }

  function renderDraft() {
    const d = state.draft;
    if (!d) return;
    const tb = d.textbook;
    const nodes = d.nodes || [];
    const cards = (d.cards || []).filter((c) => !c.archived);

    $('editorPane').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:18px;">
        <div>
          <span class="badge badge-${esc(tb.subjectId)}">${esc(stageName(tb.stage))} · ${esc(tb.gradeLabel || '通用')}</span>
          <h2 style="font-size:20px;margin-top:8px;">${esc(tb.title)}</h2>
          <p style="font-size:12.5px;color:var(--text-secondary);margin-top:4px;">
            当前发布版本：v${tb.publishedVersion} · 有效卡片：${cards.length} 张
          </p>
        </div>
        <button class="btn btn-good" id="publishBtn" type="button">发布新版本 (v${tb.publishedVersion + 1})</button>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px;">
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

      <h3 style="font-size:15px;margin-bottom:10px;">当前有效卡片（${cards.length}）</h3>
      <div>
        ${cards.length === 0 ? '<p style="color:var(--text-secondary);font-size:13.5px;">暂无卡片，请先添加目录节点再录入卡片。</p>' : cards.map((c) => `
          <div class="list-item">
            <div>
              <div style="font-weight:600;font-size:14.5px;">${esc(JSON.stringify(c.prompt))}</div>
              <div style="font-size:13px;color:var(--text-secondary);margin-top:4px;">${esc(JSON.stringify(c.answer))}</div>
            </div>
            <span class="badge badge-neutral">${esc(c.templateType)} · ${esc(c.id)}</span>
          </div>
        `).join('')}
      </div>
    `;

    $('publishBtn').addEventListener('click', async () => {
      try {
        const res = await apiFetch(`/api/v1/admin/content/textbooks/${encodeURIComponent(tb.id)}/publish`, { method: 'POST' });
        showFlash(`发布成功！版本 v${res.version}，共 ${res.cardCount} 张卡，SHA-256: ${res.sha256.slice(0, 12)}…`);
        await loadBooks();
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

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFlash();
    state.apiBase = $('apiBase').value.trim().replace(/\/$/, '');
    try {
      const res = await apiFetch('/api/v1/auth/login', {
        method: 'POST',
        body: { identifier: $('identifier').value.trim(), password: $('password').value },
      });
      if (res.user?.role !== 'parent') {
        throw new Error('该账号不是家长权限（parent），无法进入内容后台');
      }
      state.token = res.token;
      state.user = res.user;
      $('userLabel').textContent = `${res.user.email || res.user.phone}（家长）`;
      $('loginView').classList.add('hidden');
      $('adminView').classList.remove('hidden');
      $('userBar').classList.remove('hidden');
      await loadBooks();
    } catch (err) {
      showFlash(err.message, true);
    }
  });

  $('logoutBtn').addEventListener('click', async () => {
    try { await apiFetch('/api/v1/auth/logout', { method: 'POST' }); } catch {}
    state.token = '';
    state.user = null;
    $('adminView').classList.add('hidden');
    $('userBar').classList.add('hidden');
    $('loginView').classList.remove('hidden');
    $('password').value = '';
    showFlash('已安全退出登录');
  });

  $('seedBtn').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/v1/admin/content/seed-demo', { method: 'POST' });
      showFlash(`示例教材已初始化并发布（${res.seeded.length} 本）`);
      await loadBooks();
    } catch (err) {
      showFlash(err.message, true);
    }
  });

  $('toggleCreateBookBtn').addEventListener('click', () => {
    $('createBookForm').classList.toggle('hidden');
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
      state.selectedId = res.id;
      await loadBooks();
    } catch (err) {
      showFlash(err.message, true);
    }
  });
})();
