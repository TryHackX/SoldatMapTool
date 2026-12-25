import { useEffect, useMemo, useRef, useState } from 'react';
import { collectChoices, countChoices, lessonStart, probableMode, type ChoiceStats, type LessonMode } from './choiceHistory';
import type { EditorDocumentSnapshot } from './EditorDocument';

const url='/api/editor/choices';
async function readChoiceStats(signal:AbortSignal):Promise<ChoiceStats>{
  const response=await fetch(url,{signal});
  if(!response.ok)throw Error();
  return response.json();
}
function sessionId(){
  // crypto.randomUUID is unavailable on LAN HTTP origins.
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64;
  bytes[8]=(bytes[8]&63)|128;
  return Array.from(bytes,(v,i)=>([4,6,8,10].includes(i)?'-':'')+v.toString(16).padStart(2,'0')).join('');
}
type Job={body:string;sent:boolean};

export function useEditorLesson(doc:EditorDocumentSnapshot,open:boolean,hint?:string){
  const [mode,setMode]=useState<LessonMode>(()=>probableMode(doc,hint));
  const [start,setStart]=useState<number|undefined>();
  const [status,setStatus]=useState<'ready'|'pending'|'saved'|'error'>('ready');
  const [stats,setStats]=useState<ChoiceStats>();
  const [revision,update]=useState(0);
  const session=useRef(''),seq=useRef(0),last=useRef('[]');
  const pending=useRef<Job|undefined>(undefined);
  const active=start!==undefined;
  const {examples,skipped}=useMemo(()=>start===undefined?{examples:[],skipped:0}:collectChoices(doc.undoStack,start,mode),
    [doc.undoStack,start,mode]);
  const counts=countChoices(examples);
  const payload=JSON.stringify(examples);

  useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();
    const before=seq.current;
    readChoiceStats(controller.signal).then(result=>{
      if(!controller.signal.aborted&&before===seq.current)setStats(result);
    }).catch(()=>{});
    return ()=>controller.abort();
  },[open]);

  async function send(job:Job,leaving=false){
    job.sent=true;
    try{
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
        body:job.body,signal:AbortSignal.timeout(20000),keepalive:leaving&&job.body.length<20000});
      if(!response.ok)throw Error();
      const result:ChoiceStats=await response.json();
      if(pending.current!==job)return;
      pending.current=undefined;
      setStats(result);setStatus('saved');update(n=>n+1);
    }catch{
      if(pending.current===job){job.sent=false;setStatus('error');}
    }
  }

  useEffect(()=>{
    if(!active||last.current===payload)return;
    last.current=payload;
    const body=JSON.stringify({session:session.current||=sessionId(),seq:++seq.current,examples});
    const job={body,sent:false};
    pending.current=job;
    setStatus('pending');
    const timer=window.setTimeout(()=>void send(job),550);
    return ()=>window.clearTimeout(timer);
  },[active,payload]);
  useEffect(()=>{
    // Flush the final position if the editor is closed before debounce expires.
    const flush=()=>{const job=pending.current;if(job&&!job.sent)void send(job,true);};
    window.addEventListener('pagehide',flush);
    return ()=>{window.removeEventListener('pagehide',flush);flush();};
  },[]);
  function toggle(){
    if(status==='pending'||status==='error')return;
    if(active)setStart(undefined);
    else{
      session.current=sessionId();last.current='[]';
      setStart(lessonStart(doc));setStatus('ready');
    }
  }
  return {mode,setMode,active,toggle,stats,status,revision,counts,skipped,total:examples.length,
    forget:()=>{setStart(lessonStart(doc));},
    retry:()=>{const job=pending.current;if(job){setStatus('pending');void send(job);}}};
}
