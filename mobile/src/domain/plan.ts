import { planData } from '../content/midtermPlan.js';
export { planData };
export const PLAN_KEY=planData.deckKey;
export type PlanProgress={version:1;checks:Record<string,boolean>};
export const planDays=planData.phases.flatMap(p=>p.days);
const ids=new Set(planDays.flatMap(d=>d.tasks.map(t=>t.id)));
export function emptyPlan():PlanProgress{return {version:1,checks:{}};}
export function parsePlan(value:unknown):PlanProgress{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('计划进度格式不正确。');
 const v=value as Record<string,unknown>;
 if(v.version!==1||!v.checks||typeof v.checks!=='object'||Array.isArray(v.checks)||Object.keys(v).some(k=>!['version','checks'].includes(k)))throw new Error('计划进度格式不正确。');
 const checks:Record<string,boolean>={};
 for(const [id,checked] of Object.entries(v.checks)){
  if(!ids.has(id)||typeof checked!=='boolean')throw new Error('计划包含未知任务或无效勾选。');
  if(checked)checks[id]=true;
 }
 return {version:1,checks};
}
export function previewPlanImport(text:string){
 if(new TextEncoder().encode(text).length>240*1024)throw new Error('计划进度文件过大。');
 const v=JSON.parse(text);
 if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('计划进度格式不正确。');
 if(v.app!==undefined&&v.app!==planData.app)throw new Error('文件不属于期中冲刺计划。');
 if(v.deckKey!==undefined&&v.deckKey!==PLAN_KEY)throw new Error('文件不属于期中冲刺计划。');
 if(v.version!==undefined&&v.version!==1)throw new Error('计划版本不支持。');
 return parsePlan(v.payload??(v.checks?{version:v.version??1,checks:v.checks}:{version:1,checks:v}));
}
export function completedPlan(state:PlanProgress){return Object.values(state.checks).filter(Boolean).length;}
export function localDate(date=new Date()){return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;}
