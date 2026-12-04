import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { planData, planDays, parsePlan, previewPlanImport, emptyPlan, completedPlan, localDate } from '../src/domain/plan.ts';
import { encodeBackup, previewBackup } from '../src/domain/backup.ts';
import { parseSnapshot } from '../src/sync/engine.ts';
test('17天104项逐项对应网页，修订标识与就寝位置保持一致',()=>{
 const html=readFileSync(new URL('../../web/other/midterm-plan-2026.html',import.meta.url),'utf8');
 // Independent reference: execute only the existing trusted Web plan construction in a sandbox.
 const script=html.match(/<script>([\s\S]*?)<\/script>/)![1].split('const KEY =')[0];
 const original=JSON.parse(runInNewContext(`${script}; JSON.stringify(PLAN)`));
 assert.equal(planDays.length,17);assert.equal(planData.total,104);
 assert.equal(planData.goals.length,3);assert.equal(planData.rules.length,7);assert.equal(planData.examRules.length,4);
 for(const [pi,p] of original.entries())for(const [di,d] of p.days.entries()){
  const actual=planData.phases[pi].days[di];assert.equal(actual.date,d.date);
  assert.deepEqual(actual.tasks,d.tasks.map((t:any[],i:number)=>({id:`t-${d.date}-${t[3]||i}`,subject:t[0],text:t[1],minutes:t[2]})));
 }
 assert.equal(planDays.at(-1)!.tasks.at(-1)!.id,'t-2026-11-07-3');
 assert.equal(planDays.flatMap(d=>d.tasks).filter(t=>t.id.endsWith('bedtime-reading-v1')).length,17);
 assert.equal(localDate(new Date(2026,9,26,0,1)),'2026-10-26');
});
test('网页勾选迁入、服务端快照与全量备份保持计划状态；拒绝未知任务',()=>{
 const id=planDays[0].tasks[0].id;const state={version:1 as const,checks:{[id]:true}};
 assert.equal(completedPlan(state),1);assert.deepEqual(parsePlan({...state,checks:{...state.checks,[planDays[0].tasks[1].id]:false}}),state);
 assert.deepEqual(previewPlanImport(JSON.stringify({app:planData.app,...state})),state);
 assert.deepEqual(previewPlanImport(JSON.stringify(state.checks)),state);
 for(const v of [{version:2,checks:{}},{version:1,checks:{unknown:true}},{version:1,checks:{[id]:null}},{version:1,checks:{[id]:1}}])assert.throws(()=>parsePlan(v));
 assert.deepEqual(parseSnapshot(planData,{deckKey:planData.deckKey,revision:1,schemaVersion:1,payload:state,updatedAt:new Date().toISOString()}).payload,state);
 const text=encodeBackup([{deckKey:planData.deckKey,payload:state}],[planData]);assert.deepEqual(previewBackup(text,[planData])[0].payload,state);
 assert.deepEqual(emptyPlan(),{version:1,checks:{}});
});
