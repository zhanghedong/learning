import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createCore, emptyRecitations, firstChars, parseRecitations, previewRecitationImport, RECITATION_KEY, recitationModel } from '../src/domain/recitations.ts';
import { flatten, emptyProgress, previewImport, type Deck } from '../src/domain/flashcards.ts';
import { encodeBackup, previewBackup, type Payload } from '../src/domain/backup.ts';
import { createProgressStore, PROGRESS_SCHEMA, type SQLExecutor } from '../src/storage/progressStore.ts';
const decks:Deck[]=['grade3b','grade4a','grade7b','grade8s','characters','other'].map(id=>JSON.parse(readFileSync(new URL(`../src/content/${id}.json`,import.meta.url),'utf8')));
const reci:Deck={deckKey:RECITATION_KEY,kind:'recitations',title:'古诗文',app:'pep-chinese-grade8a-recitations',total:312,units:[]};
const all=[...decks,reci];
test('六套教材数量、旧键、词性音标与空导出兼容',()=>{
 assert.deepEqual(decks.map(d=>flatten(d).length),[138,94,575,637,242,42]);
 for(const deck of decks){const words=flatten(deck);assert.equal(new Set(words.map(w=>w.key)).size,deck.total);const imported=previewImport(deck,JSON.stringify({app:deck.app,version:1,status:{[words[0].key]:'got'}}));assert.equal(imported.state.status[words[0].key],'got');assert.deepEqual(previewImport(deck,JSON.stringify({app:deck.app,version:1,status:{}})).state.status,{});}
 assert.equal(flatten(decks[4])[0].key,'第1课《邓稼先》|元勋');assert.ok(flatten(decks[3]).some(w=>w.pos&&w.phonetic));
});
test('古诗文 UTF-16 分段、重点词位置与固定题序',()=>{
 assert.equal(recitationModel.pieces.length,26);assert.equal(recitationModel.vocabItems.length,205);assert.equal(recitationModel.itemMap.size,312);
 for(const p of recitationModel.pieces){assert.equal(p.chunks.map(c=>c.content).join(''),p.content);for(const v of p.vocabs)assert.equal(p.content.slice(v.localIndex,v.localIndex+v.word.length),v.word,`${p.title}:${v.word}`);}
 const c=createCore();assert.equal(c.hashString('三峡'),1107900447); // Web FNV-1a, UTF-16 code units.
 const p=c.model.pieces[0];assert.equal(p.chunks.length,4);const quiz=c.makeQuiz(p);assert.deepEqual(quiz.questions.map(q=>q.itemId),['l1-p1-v1','l1-p1-v10','l1-p1-v19','l1-p1-v28','l1-p1-v27']);
 assert.deepEqual(quiz,c.makeQuiz(p));assert.equal(firstChars('天地，宇宙。'),'天＿，宇＿。');
});
test('首次检测不判掌握；跨轮升级、提示不升级和错项最多重试一次',()=>{
 const c=createCore();const p=c.model.pieces[0];c.ui.quiz=c.makeQuiz(p);c.answerQuiz(c.ui.quiz.questions[0].answer);assert.equal(c.state.items[c.ui.quiz.questions[0].itemId!].stage,1);
 c.exposePiece(p);c.getPieceState(p.id).learned=true;c.ui.reviewFilter=p.id;c.startRound();assert.equal(c.state.roundCounter,1);assert.equal(c.ui.round!.queue.length,10);
 const id=c.ui.round!.queue[0].itemId;c.answerReview('bad',false,false);assert.equal(c.ui.round!.queue.filter(e=>e.itemId===id).length,2);assert.equal(c.state.items[id].wrong,1);
 while(c.ui.round!.queue[c.ui.round!.index].itemId!==id||c.ui.round!.index===0){c.nextReviewQuestion();if(c.ui.round!.queue[c.ui.round!.index].itemId!==id)c.answerReview('good',false,true);}
 c.answerReview('bad',false,false);assert.equal(c.ui.round!.queue.filter(e=>e.itemId===id).length,2);
 const d=createCore(emptyRecitations());d.exposePiece(p);d.getPieceState(p.id).learned=true;d.startRound();const first=d.ui.round!.queue[0].itemId;d.answerReview('hint',true,true);assert.equal(d.state.items[first].stage,1);
 d.ui.reviewFeedback=null;d.answerReview('good',false,true);assert.equal(d.state.items[first].stage,2);d.ui.reviewFeedback=null;d.answerReview('good',false,true);assert.equal(d.state.items[first].stage,2);
 d.startRound();const next=d.ui.round!;next.queue=[{itemId:first,retry:false}];d.answerReview('good',false,true);assert.equal(d.state.items[first].stage,3);
 assert.equal(parseRecitations(d.state).items[first].stage,3);
});
test('古诗文网页导出与旧同步结构互通，拒绝越界和错误教材',()=>{
 const c=createCore();c.getPieceState('l1-p1').started=true;c.exposePiece(c.model.pieces[0]);c.state.pref={view:'full',pieceId:'l1-p1'};
 const direct=previewRecitationImport(JSON.stringify({app:reci.app,version:1,state:c.state}));assert.deepEqual(direct.state,c.state);
 const legacy=previewRecitationImport(JSON.stringify({status:c.state.items,pref:{pieces:c.state.pieces,ui:c.state.pref,roundCounter:0}}));assert.deepEqual(legacy.state,c.state);
 assert.throws(()=>parseRecitations({...c.state,roundCounter:-1}));assert.throws(()=>previewRecitationImport(JSON.stringify({app:'enwk',state:c.state})));
});
test('全教材文件校验、混合进度恢复原子性与旧上传快照保留',async()=>{
 const raw=new DatabaseSync(':memory:');raw.exec(PROGRESS_SCHEMA);const tx:SQLExecutor={async runAsync(s,...p){return raw.prepare(s).run(...p);},async getFirstAsync<T>(s:string,...p:(string|number|null)[]){return (raw.prepare(s).get(...p) as T)??null;},async getAllAsync<T>(s:string,...p:(string|number|null)[]){return raw.prepare(s).all(...p) as T[];},async execAsync(s){raw.exec(s);}};
 const store=createProgressStore(async()=>({...tx,async withExclusiveTransactionAsync(fn){raw.exec('BEGIN');try{await fn(tx);raw.exec('COMMIT');}catch(e){raw.exec('ROLLBACK');throw e;}}}));
 const entries=all.map(d=>({deckKey:d.deckKey,payload:d.kind==='recitations'?emptyRecitations():emptyProgress()}));
 const text=encodeBackup(entries,all);assert.equal(previewBackup(text,all).length,7);assert.ok(!text.includes('token'));
 assert.throws(()=>previewBackup(JSON.stringify({app:'review-mobile-backup',version:1,decks:[entries[0],entries[0]]}),all));
 await store.replaceMany<Payload>('A',entries,'restore',text);assert.equal(await store.pendingCount('A'),7);
 assert.equal((await store.read<Payload>('B',RECITATION_KEY)).localRevision,0);
 const out=await store.prepare('A',decks[0].deckKey);await store.replaceMany<Payload>('A',entries,'restore');assert.deepEqual(await store.prepare('A',decks[0].deckKey),out);
 const before=await store.readMany<Payload>('A',all.map(d=>d.deckKey));raw.exec(`CREATE TRIGGER fail BEFORE UPDATE ON account_progress WHEN new.deck_key='${RECITATION_KEY}' BEGIN SELECT RAISE(ABORT,'full disk');END;`);
 await assert.rejects(store.replaceMany<Payload>('A',entries,'restore','do not retain failed import'));assert.deepEqual(await store.readMany<Payload>('A',all.map(d=>d.deckKey)),before);
 assert.equal((await store.sources('A',RECITATION_KEY))[0].source_text,text);raw.close();
});
