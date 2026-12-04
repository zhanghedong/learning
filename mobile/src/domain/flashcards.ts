export type Deck = { kind?: string; subject?: string; deckKey: string; title: string; app: string; total: number; units: { unit: string; lessons: { lesson: string; words: string[][] }[] }[] };
export type Mark = 'got' | 'review';
export type Pref = { unit: number; lesson: number; dir: number; peekAll: boolean; sound: boolean; lastKey?: string; lastIdx?: number };
export type Progress = { status: Record<string, Mark>; pref: Pref };
export type Word = { key: string; en: string; cn: string; unit: string; lesson: string; u: number; l: number; pos?: string; phonetic?: string };
export function emptyProgress(): Progress { return { status: {}, pref: { unit: 0, lesson: -1, dir: 0, peekAll: false, sound: true } }; }
export function flatten(deck: Deck): Word[] {
  return deck.units.flatMap((u, ui) => u.lessons.flatMap((l, li) => l.words.map(([en, cn, pos, phonetic]) => ({ key: deck.subject === 'chinese' ? `${l.lesson}|${en}` : `${ui}|${l.lesson}|${en}`, en, cn, pos, phonetic, unit: u.unit, lesson: l.lesson, u: ui, l: li }))));
}
export function scopeWords(deck: Deck, pref: Pref): Word[] { return flatten(deck).filter(w => pref.unit < 0 || (w.u === pref.unit && (pref.lesson < 0 || w.l === pref.lesson))); }
export function buildDeck(deck: Deck, state: Progress) {
  const scope = scopeWords(deck, state.pref);
  const news = scope.filter(w => !state.status[w.key]); const reviews = scope.filter(w => state.status[w.key] === 'review');
  const phase = state.pref.peekAll ? 'all' : news.length ? 'learn' : reviews.length ? 'review' : 'done';
  const words = state.pref.peekAll ? scope : news.length ? news : reviews;
  const saved = words.findIndex(w => w.key === state.pref.lastKey);
  const index = saved >= 0 ? saved : Math.min(Math.max(0, state.pref.lastIdx ?? 0), Math.max(0, words.length - 1));
  return { scope, words, index, phase };
}
export function counts(state: Progress, words?: Word[]) {
  const values = words ? words.map(w => state.status[w.key]) : Object.values(state.status);
  return { got: values.filter(v => v === 'got').length, review: values.filter(v => v === 'review').length };
}
export function move(deck: Deck, state: Progress, offset: number): Progress {
  const list = buildDeck(deck, state); const index = Math.min(Math.max(0, list.index + offset), Math.max(0, list.words.length - 1));
  return { ...state, pref: { ...state.pref, lastIdx: index, lastKey: list.words[index]?.key } };
}
// Match Web: marking advances within the current queue; rebuild only at its end.
export function markWord(deck: Deck, state: Progress, word: Word, mark: Mark, queue?: Word[], cursor?: number): Progress {
  const list = queue ? { words: queue, index: cursor ?? 0 } : buildDeck(deck, state);
  const status = { ...state.status, [word.key]: mark };
  const next = list.words[list.index + 1];
  const result = { ...state, status, pref: { ...state.pref } };
  if (next) { result.pref.lastKey = next.key; result.pref.lastIdx = list.index + 1; }
  else if (state.pref.peekAll) { result.pref.lastKey = word.key; result.pref.lastIdx = list.index; }
  else { delete result.pref.lastKey; result.pref.lastIdx = 0; }
  return result;
}
export function resetScope(deck: Deck, state: Progress): Progress {
  const status = { ...state.status }; for (const word of scopeWords(deck, state.pref)) delete status[word.key];
  return { status, pref: { ...state.pref, peekAll: false, lastKey: undefined, lastIdx: 0 } };
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
export function parseProgress(deck: Deck, value: unknown, strict = true): Progress {
  if (!object(value) || !object(value.status) || !object(value.pref)) throw new Error('进度结构不正确。');
  const keys = new Set(flatten(deck).map(w => w.key)); const status: Record<string, Mark> = {};
  for (const [key, mark] of Object.entries(value.status)) {
    if (!keys.has(key) || (mark !== 'got' && mark !== 'review')) { if (strict) throw new Error('进度包含未知条目或无效状态。'); }
    else status[key] = mark;
  }
  const source = value.pref; const unit = Number(source.unit ?? 0); const lesson = Number(source.lesson ?? -1);
  const pref: Pref = { ...emptyProgress().pref, unit, lesson, dir: Number(source.dir ?? 0),
    peekAll: source.peekAll === true, sound: source.sound !== false };
  if (!Number.isInteger(unit) || unit < -1 || unit >= deck.units.length || !Number.isInteger(lesson) || lesson < -1
    || (unit === -1 && lesson !== -1) || (unit >= 0 && lesson >= deck.units[unit].lessons.length) || ![0, 1].includes(pref.dir)) throw new Error('学习范围不正确。');
  if (typeof source.lastKey === 'string' && keys.has(source.lastKey)) pref.lastKey = source.lastKey;
  const index = Number(source.lastIdx ?? 0);
  if (Number.isInteger(index) && index >= 0 && index < deck.total) pref.lastIdx = index;
  else if (strict) throw new Error('学习位置不正确。');
  return { status, pref };
}
export function previewImport(deck: Deck, text: string) {
  if (new TextEncoder().encode(text).length > 256 * 1024) throw new Error('导入文本超过 256 KiB。');
  const data: unknown = JSON.parse(text); if (!object(data)) throw new Error('导入内容必须是 JSON 对象。');
  if (data.deckKey !== undefined && data.deckKey !== deck.deckKey) throw new Error('导入内容属于其他教材。');
  if (data.app !== undefined && data.app !== deck.app) throw new Error('导出文件不属于这套教材。');
  if (data.version !== undefined && data.version !== 1) throw new Error('不支持该导出版本。');
  const payload = object(data.payload) ? data.payload : data;
  const source = object(payload.status) ? payload.status : payload;
  const keys = new Set(flatten(deck).map(w => w.key)); let unknown = 0; let invalid = 0;
  const status: Record<string, Mark> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!keys.has(key)) unknown++;
    else if (value !== 'got' && value !== 'review') invalid++;
    else status[key] = value;
  }
  if (!Object.keys(status).length && (Object.keys(source).length || (!object(payload.status) && data.app === undefined))) throw new Error('没有这套教材的有效记录，请核对所选教材。');
  const state = parseProgress(deck, { status, pref: object(payload.pref) ? payload.pref : emptyProgress().pref }, false);
  state.pref.peekAll = false; delete state.pref.lastKey; state.pref.lastIdx = 0;
  return { state, unknown, invalid, ...counts(state) };
}
export function speakable(s: string) { return s.replace(/\bDr\.?/g, 'doctor').replace(/\bsb\.?/g, ' somebody ').replace(/\bsth\.?/g, ' something ').replace(/=/g, ' ').replace(/\.\.\.|…/g, ' ').replace(/\//g, ' or ').replace(/\s+/g, ' ').trim(); }
