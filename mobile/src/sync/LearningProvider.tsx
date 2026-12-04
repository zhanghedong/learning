import type { PlanProgress } from '../domain/plan';
import { AppState } from 'react-native';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { firstDeck, manifest } from '../content';
import type { Progress } from '../domain/flashcards';
import type { RecitationState } from '../domain/recitations';
import { ApiError, request } from '../api/client';
import { progressStore } from '../storage/database';
import { accountScope, GUEST_SCOPE, type RecordState } from '../storage/progressStore';
import { synchronize } from './engine';
type Payload = Progress | RecitationState | PlanProgress;
type Learning<P> = {
 scope:string;record:RecordState<P>|null;loading:boolean;saving:boolean;syncing:boolean;error:string;syncError:string;
 edit:(change:(state:P)=>P,reason?:string,source?:string)=>Promise<void>;sync:()=>void;resolve:(choice:'local'|'server')=>Promise<void>;importGuest:()=>Promise<void>;
};
type State = {scope:string; records:Record<string,RecordState<Payload>>;loading:boolean;saving:boolean;syncing:boolean;error:string;syncErrors:Record<string,string>;
 edit:(key:string,change:(state:Payload)=>Payload,reason?:string,source?:string)=>Promise<void>;sync:()=>void;resolve:(key:string,choice:'local'|'server')=>Promise<void>};
const Context=createContext<State|null>(null);
export function LearningProvider({children}:{children:ReactNode}) {
 const auth=useAuth(); const session=auth.session;
 const scope=session?accountScope(auth.base,session.user.id):GUEST_SCOPE;
 const currentScope=useRef(scope);currentScope.current=scope;
 const [records,setRecords]=useState<Record<string,RecordState<Payload>>>({});
 const [loading,setLoading]=useState(true);const [saving,setSaving]=useState(false);const saveLock=useRef(false);
 const [syncing,setSyncing]=useState(false);const [error,setError]=useState('');const [syncErrors,setSyncErrors]=useState<Record<string,string>>({});
 const syncRef=useRef<()=>void>(()=>{});
 useEffect(()=>{
  if(!auth.ready)return;
  let cancelled=false,running=false,again=false,failures=0;const blocked=new Set<string>();
  let timer:ReturnType<typeof setTimeout>|undefined, controller:AbortController|undefined;
  const active=()=>!cancelled&&currentScope.current===scope;
  setLoading(true);setRecords({});setError('');setSyncErrors({});setSyncing(false);
  async function reload(){
   try {const rows=await Promise.all(manifest.map(d=>progressStore.read<Payload>(scope,d.deckKey))); if(active()){setRecords(Object.fromEntries(rows.map(row=>[row.deckKey,row])));setLoading(false);}}
   catch(e){if(active()){setError(String(e));setLoading(false);}}
  }
  function schedule(ms=0){
   if(!active()||!session||session.user.mustChangePassword)return;
   if(running){again=true;return;}if(timer)clearTimeout(timer);timer=setTimeout(()=>{void run();},ms);
  }
  async function run(){
   if(!active()||!session||AppState.currentState==='background')return;
   if(running){again=true;return;}running=true;again=false;setSyncing(true);controller=new AbortController();let transient=false;
   try {
    for(const deck of manifest){
     if(!active())break;if(blocked.has(deck.deckKey))continue;
     try {
      const path=`/progress?deckKey=${encodeURIComponent(deck.deckKey)}`;
      const result=await synchronize<Payload>(progressStore,scope,deck,{
       get:()=>request(auth.base,path,undefined,session.token,{signal:controller!.signal}),
       put:sent=>request(auth.base,path,{baseRevision:sent.baseRevision,mutationId:sent.mutationId,schemaVersion:1,payload:sent.payload,reason:sent.reason},session.token,{method:'PUT',signal:controller!.signal}),
      },active);
      if(active()){setSyncErrors(v=>({...v,[deck.deckKey]:''}));if(result==='pending')again=true;}
     }catch(e){
      if(!active())break;
      setSyncErrors(v=>({...v,[deck.deckKey]:e instanceof Error?e.message:'同步失败，本机进度已保留。'}));
      if(e instanceof ApiError&&e.status===401){await auth.invalidateSession(session.token);return;}
      if(!(e instanceof ApiError)||e.status>=500||e.status===429)transient=true;else blocked.add(deck.deckKey);
     }
    }
   }finally{
    running=false;failures=transient?failures+1:0;
    if(active()){setSyncing(false);await reload();if(failures)schedule(Math.min(30_000,1000*2**Math.min(5,failures)));else if(again)schedule(750);}
   }
  }
  const unsubscribe=progressStore.subscribe((changed,local)=>{if(changed===scope&&active()){void reload();if(local)schedule(750);}});
  const app=AppState.addEventListener('change',state=>{if(state==='active')schedule();});
  const interval=setInterval(()=>{if(AppState.currentState==='active')schedule();},30_000);
  syncRef.current=()=>{blocked.clear();void reload().then(()=>schedule());};
  void reload().then(()=>schedule());
  return()=>{cancelled=true;controller?.abort();if(timer)clearTimeout(timer);clearInterval(interval);app.remove();unsubscribe();};
 },[auth.ready,scope,session?.token,session?.user.mustChangePassword]);
 async function edit(key:string,change:(state:Payload)=>Payload,reason='update',source?:string){
  if(saveLock.current||!auth.ready)throw new Error('正在保存，请稍后重试。');
  const target=scope;saveLock.current=true;setSaving(true);setError('');
  try{const row=await progressStore.edit<Payload>(target,key,change,reason,source);if(currentScope.current===target)setRecords(v=>({...v,[key]:row}));}
  catch(e){if(currentScope.current===target)setError(e instanceof Error?e.message:'本地保存失败。');throw e;}
  finally{saveLock.current=false;setSaving(false);}
 }
 return <Context.Provider value={{scope,records,loading:loading||!auth.ready,saving,syncing,error,syncErrors,edit,sync:()=>syncRef.current(),resolve:async(key,choice)=>{await progressStore.resolve(scope,key,choice);}}}>{children}</Context.Provider>;
}
export function useLearning<P=Progress>(key=firstDeck.deckKey):Learning<P>{
 const context=useContext(Context);if(!context)throw new Error('LearningProvider missing');
 const row=context.records[key];
 return {...context,record:row?.scope===context.scope?row as RecordState<P>:null,loading:context.loading||row?.scope!==context.scope,syncError:context.syncErrors[key]??'',
 edit:(change,reason,source)=>context.edit(key,s=>change(s as P) as Payload,reason,source),resolve:choice=>context.resolve(key,choice),
 importGuest:async()=>{const guest=await progressStore.read<Payload>(GUEST_SCOPE,key);await context.edit(key,()=>guest.payload,'guest');}};
}
