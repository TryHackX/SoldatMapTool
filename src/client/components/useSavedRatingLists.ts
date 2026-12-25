import {useEffect,useRef,useState} from 'react';
import type {ListPosition,SavedListInfo,SavedRatingList} from '@shared/savedRatingLists';
import {jobRequest} from '../utils/jobRequest';

const path='/api/library/training/lists';
function write<T>(action:string,value:unknown) {
  const body=JSON.stringify(value);
  return jobRequest<T>(path+'/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body,
    keepalive:action==='position'&&body.length<20000,signal:AbortSignal.timeout(15000)});
}

// A modal can be closed and reopened while its last request is still in flight.
// Keep writes ordered and wait for them before reading a bookmark back.
let pending=Promise.resolve();
function enqueue<T>(operation:()=>Promise<T>){
  const next=pending.then(operation);
  pending=next.then(()=>{},()=>{});
  return next;
}
export async function loadSaved(id:string){
  await pending;
  return jobRequest<SavedRatingList>(path+'/'+encodeURIComponent(id),{signal:AbortSignal.timeout(15000)});
}
function summary({list:_,...info}:SavedRatingList){return info;}

export function useSavedRatingLists(open:boolean,active:SavedListInfo|undefined,position:ListPosition|undefined){
  const [saved,setSaved]=useState<SavedListInfo[]>([]);
  const [unavailable,setUnavailable]=useState(false);
  const [status,setStatus]=useState<'saving'|'ok'|'error'|'conflict'>('ok');
  const [retry,setRetry]=useState(0);
  const latest=useRef('');
  const generation=useRef(0);

  useEffect(()=>{
    if(!open)return;
    const token=++generation.current;
    const controller=new AbortController();
    void pending.then(()=>jobRequest<{items:SavedListInfo[]}>(path,{signal:controller.signal})).then(({items})=>{
      if(token===generation.current){setSaved(items);setUnavailable(false);}
    }).catch(()=>{if(!controller.signal.aborted&&token===generation.current)setUnavailable(true);});
    return ()=>controller.abort();
  },[open]);

  async function saveNamed(name:string,list:string,current?:SavedListInfo){
    const item=await enqueue(async()=>{
      // Keep the most recent cursor even when the map order is edited.
      // The server can relocate it by map ID, or clamp the old page.
      const prior=current?await jobRequest<SavedRatingList>(path+'/'+current.id,{signal:AbortSignal.timeout(15000)}):undefined;
      return write<SavedRatingList>('save',{id:current?.id,version:current?.version,name,list,position:prior?.position});
    });
    ++generation.current;
    setUnavailable(false);
    setSaved(items=>[summary(item),...items.filter(row=>row.id!==item.id)]);
    return item;
  }

  async function deleteSaved({id,version}:SavedListInfo){
    await enqueue(()=>write('delete',{id,version}));
    ++generation.current;
    setSaved(items=>items.filter(item=>item.id!==id));
  }

  useEffect(()=>{
    if(!active||!position||open)return;
    const {id,version}=active;
    const key=JSON.stringify([id,version,position,retry]);
    if(latest.current===key)return;
    latest.current=key;
    setStatus('saving');
    void enqueue(()=>write<SavedListInfo>('position',{id,version,position})).then(info=>{
      if(latest.current!==key)return;
      setStatus('ok');
      setSaved(items=>items.map(item=>item.id===id&&item.version===version?info:item));
    }).catch((e:unknown)=>{
      if(latest.current===key)setStatus(e instanceof Error&&e.message==='conflict'?'conflict':'error');
    });
  },[active,position,open,retry]);
  return {saved,unavailable,status,saveNamed,deleteSaved,retry:()=>setRetry(n=>n+1)};
}
