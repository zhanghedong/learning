import { createCore, type RecitationState, type Piece } from '../content/recitationCore.js';
export { createCore };
export type { RecitationState, Piece };
export const RECITATION_KEY = 'textbooks/pep/chinese/grade8a-required-recitations';
export const recitationModel = createCore().model;
export function emptyRecitations(): RecitationState { return createCore().defaultState(); }
function obj(v: unknown): v is Record<string, unknown> { return !!v && typeof v === 'object' && !Array.isArray(v); }
function integer(v: unknown, max = Number.MAX_SAFE_INTEGER): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max; }
export function parseRecitations(value: unknown, strict = true): RecitationState {
 if(!obj(value) || value.version !== 1 || !obj(value.items) || !obj(value.pieces) || !obj(value.pref) || !integer(value.roundCounter)) throw new Error('古诗文进度结构不正确。');
 const out = emptyRecitations(); out.roundCounter = value.roundCounter;
 for(const [id,record] of Object.entries(value.items)) {
  if(!recitationModel.itemMap.has(id)) { if(strict) throw new Error('未知的重点词或背诵段。'); continue; }
  if(!obj(record) || !integer(record.stage,3) || !integer(record.correct) || !integer(record.wrong) || !integer(record.lastCorrectRound) || record.lastCorrectRound > out.roundCounter || !['','good','hint','bad'].includes(String(record.lastSelf ?? ''))) throw new Error('古诗文学习阶段不正确。');
  out.items[id] = { stage: record.stage, correct:record.correct, wrong:record.wrong, lastCorrectRound:record.lastCorrectRound, lastSelf:String(record.lastSelf ?? '') };
 }
 for(const [id,record] of Object.entries(value.pieces)) {
  if(!recitationModel.pieceMap.has(id)) { if(strict) throw new Error('未知的篇目。'); continue; }
  if(!obj(record) || typeof record.started !== 'boolean' || typeof record.learned !== 'boolean' || !integer(record.step,3)) throw new Error('篇目进度不正确。');
  out.pieces[id] = {started:record.started,learned:record.learned,step:record.step};
 }
 const pref = value.pref;
 if(!['overview','learn','review','full'].includes(String(pref.view)) || (pref.pieceId !== null && (typeof pref.pieceId !== 'string' || !recitationModel.pieceMap.has(pref.pieceId)))) throw new Error('古诗文阅读位置不正确。');
 out.pref = {view:String(pref.view),pieceId:pref.pieceId as string|null}; return out;
}
export function previewRecitationImport(text: string) {
 if(new TextEncoder().encode(text).length>256*1024) throw new Error('导入文本超过 256 KiB。');
 const data:unknown=JSON.parse(text); if(!obj(data)) throw new Error('进度必须是 JSON 对象。');
 if(data.app !== undefined && data.app !== 'pep-chinese-grade8a-recitations') throw new Error('导入内容属于其他教材。');
 if(data.deckKey !== undefined && data.deckKey !== RECITATION_KEY) throw new Error('导入内容属于其他教材。');
 if(data.version !== undefined && data.version !== 1) throw new Error('导出版本不支持。');
 const v=obj(data.payload)?data.payload:data;
 const p=obj(v.pref)?v.pref:{};
 const source=obj(v.state)?v.state: obj(v.items)?v: {version:1, items:v.status, pieces:p.pieces??{}, pref:p.ui??{view:'overview',pieceId:null},roundCounter:p.roundCounter??0};
 const items=obj(source.items)?source.items:{}; const pieces=obj(source.pieces)?source.pieces:{};
 const unknown=Object.keys(items).filter(k=>!recitationModel.itemMap.has(k)).length+Object.keys(pieces).filter(k=>!recitationModel.pieceMap.has(k)).length;
 const state=parseRecitations(source,false); const stats=createCore(state).progressStats();
 return {state,unknown,stats};
}
export function firstChars(text: string) {
 let show=true;
 return Array.from(text).map(c=>{ if('，。！？；：、'.includes(c)) {show=true;return c;} if(show&&c.trim()){show=false;return c;} return c.trim()?'＿':c;}).join('');
}
export function maskedKeywords(piece: Piece, start: number, end: number) {
 const source=piece.content.slice(start,end).split('');
 const vocabs=piece.vocabs.filter(v=>v.localIndex>=start&&v.localIndex<end);
 if(!vocabs.length) return firstChars(source.join(''));
 for(const v of vocabs) for(let i=v.localIndex-start;i<Math.min(source.length,v.localIndex-start+v.word.length);i++) source[i]='＿';
 return source.join('');
}
