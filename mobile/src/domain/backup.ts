import { parsePlan, previewPlanImport, completedPlan, type PlanProgress } from './plan.ts';
import { parseProgress, previewImport, type Deck, type Progress } from './flashcards.ts';
import { parseRecitations, previewRecitationImport, type RecitationState } from './recitations.ts';
export type Payload=Progress|RecitationState|PlanProgress;
export type BackupEntry={deckKey:string;payload:Payload};
export const BACKUP_LIMIT=2*1024*1024;
function obj(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v);}
export function encodeBackup(entries:BackupEntry[],decks:Deck[]){
 const data={app:'review-mobile-backup',version:1,exportedAt:new Date().toISOString(),decks:entries};
 const text=JSON.stringify(data,null,2);previewBackup(text,decks);return text;
}
export function previewBackup(text:string,decks:Deck[]):BackupEntry[]{
 if(new TextEncoder().encode(text).length>BACKUP_LIMIT)throw new Error('备份文件超过 2 MiB。');
 const value:unknown=JSON.parse(text);
 if(!obj(value)||value.app!=='review-mobile-backup'||value.version!==1||!Array.isArray(value.decks)||!value.decks.length||value.decks.length>decks.length)throw new Error('不是支持的全教材备份文件。');
 const seen=new Set<string>();
 return value.decks.map((entry:unknown)=>{
  if(!obj(entry)||typeof entry.deckKey!=='string')throw new Error('备份教材字段不正确。');
  const deck=decks.find(d=>d.deckKey===entry.deckKey);if(!deck||seen.has(deck.deckKey))throw new Error('备份包含未知或重复教材。');seen.add(deck.deckKey);
  if(new TextEncoder().encode(JSON.stringify(entry.payload)).length>240*1024)throw new Error('单套教材进度过大，无法同步。');
  return {deckKey:deck.deckKey,payload:deck.kind==='plan'?parsePlan(entry.payload):deck.kind==='recitations'?parseRecitations(entry.payload):parseProgress(deck,entry.payload)};
 });
}
export function previewSingle(text:string,deck:Deck){
 if(deck.kind==='plan'){const state=previewPlanImport(text);return {entry:{deckKey:deck.deckKey,payload:state} as BackupEntry,notice:`已完成 ${completedPlan(state)}/${deck.total} 项任务`};}
 if(deck.kind==='recitations'){const preview=previewRecitationImport(text);return {entry:{deckKey:deck.deckKey,payload:preview.state} as BackupEntry,notice:`已学 ${preview.stats.learnedPieces} 篇，重点词掌握 ${preview.stats.vocabMastered} 项，未知 ${preview.unknown} 项`};}
 const preview=previewImport(deck,text);return {entry:{deckKey:deck.deckKey,payload:preview.state} as BackupEntry,notice:`已掌握 ${preview.got}，需复习 ${preview.review}；未知 ${preview.unknown}，无效 ${preview.invalid}`};
}
