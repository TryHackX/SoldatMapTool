import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, ChartNoAxesCombined, X } from 'lucide-react';
import { headline, type LearningKind, type LearningScore, type MatchedScore, type TrainingHistory, type TrainingResult } from '@shared/trainingResults';
import { locale,t } from '../i18n';
import { MODE_NAMES, type TrainingMode } from '@shared/trainingLabels';
import { useModalDismiss } from '../utils/useModalDismiss';
import { sceneryLabel } from './sceneryTerms';
import { acknowledge, changeLabel, kindLabel, learningSections, type ResultKind } from './LearningTools';

const date=(n:number)=>new Date(n).toLocaleString(locale,{dateStyle:'short',timeStyle:'medium'});
const percent=(n:number,total:number)=>(n/total).toLocaleString(locale,{style:'percent',maximumFractionDigits:1});
const shade=(s:MatchedScore)=>s.fixed>s.lost?'text-emerald-300':s.fixed<s.lost?'text-amber-300':'text-zinc-300';
function category(kind:LearningKind,name:string) {
  if(kind==='scenery')return sceneryLabel(name);
  if(name==='exclude')return t('excluded_2');
  const mode=MODE_NAMES[name as TrainingMode];
  return mode?t(mode):name;
}

function Comparison({score}:{score:MatchedScore}){
  return <section className="rounded-lg border border-zinc-700 bg-zinc-950/60 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-semibold text-zinc-200">{t('same_examples',{n:score.total})}</h4>
      <strong className={'text-base tabular-nums '+shade(score)}>{changeLabel(score)}</strong>
    </div>
    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
      <span className="flex items-center gap-1.5 text-zinc-300">
        {percent(score.before,score.total)}<ArrowRight size={14}/><strong className="text-white">{percent(score.correct,score.total)}</strong>
      </span>
      <span className="text-emerald-300">{t('errors_fixed',{n:score.fixed})}</span>
      <span className={score.lost?'text-amber-300':'text-zinc-400'}>{t('new_errors',{n:score.lost})}</span>
    </div>
  </section>;
}

function Scores({score,kind}:{score:LearningScore;kind:LearningKind}){
  const [all,setAll]=useState(false);
  if(!score.total)return <p className="text-zinc-400">{t('this_training_has_no_examples_set_aside')}</p>;
  const labels=score.classes;
  const name=(key:string)=>category(kind,key);
  const items=all?labels:labels.slice(0,6);
  return <div className="space-y-3">
    {score.matched&&<Comparison score={score.matched}/>}
    {score.shifts?.length&&<details className="rounded-md border border-zinc-700 p-3">
      <summary className="cursor-pointer font-semibold text-cyan-100">{t('which_answers_changed')}</summary>
      <p className="my-1.5 text-zinc-400">{t('previous_answer_new_answer_on_the_same')}</p>
      {score.shifts.map(({from,to,fixed,count})=><p key={[from,to,fixed].join('/')} className="flex flex-wrap items-center gap-x-2 py-0.5">
        <span className={fixed?'text-emerald-300':'text-amber-300'}>{fixed?t('corrected'):t('new_error')}</span>
        <span>{name(from)} → {name(to)}</span><strong className="ml-auto">× {count}</strong>
      </p>)}
    </details>}
    <div className="space-y-2.5">
      {items.map(row=><div key={row.label} className="grid grid-cols-[minmax(5rem,1.5fr)_minmax(2rem,2fr)_4.7rem_3.5rem] items-center gap-2 tabular-nums">
        <span className="break-words text-zinc-200">{name(row.label)}</span>
        <div className="h-1.5 overflow-hidden rounded-full bg-zinc-700" aria-hidden="true">
          <div className="h-full rounded-full bg-cyan-400" style={{width:100*row.correct/row.total+'%'}}/>
        </div>
        <span className="text-right text-zinc-400">{row.correct}/{row.total}</span>
        <strong className="text-right text-zinc-100">{percent(row.correct,row.total)}</strong>
        {row.matched&&(row.matched.fixed>0||row.matched.lost>0)&&<span className="col-span-full -mt-2 text-[11px] text-zinc-400">
          {t('compared',{n:row.matched.total})} · <span className="text-emerald-300">{t('errors_fixed',{n:row.matched.fixed})}</span>
          {' · '}<span className="text-amber-300">{t('new_errors',{n:row.matched.lost})}</span>
        </span>}
      </div>)}
      {labels.length>6&&<button type="button" className="text-cyan-200 hover:underline" onClick={()=>setAll(v=>!v)}>
        {all?t('show_less'):t('all_categories_2',{n:labels.length})}</button>}
    </div>
    {!!score.confusions.length&&<div className="space-y-1 border-t border-zinc-700/70 pt-3">
      <h4 className="mb-1.5 font-semibold text-zinc-300">{t('frequent_mistakes_right_category_answer')}</h4>
      {score.confusions.map(({actual,predicted,count})=><div key={actual+'/'+predicted} className="flex items-center gap-2 text-zinc-300">
        <span>{name(actual)}</span><ArrowRight size={13} className="shrink-0 text-zinc-500"/>
        <span className="text-amber-200">{name(predicted)}</span><span className="ml-auto tabular-nums">× {count}</span>
      </div>)}
    </div>}
  </div>;
}

function Report({kind,item}:{kind:LearningKind;item:TrainingResult}){
  const {weak,owner}=item,score=headline(item);
  const review=kind==='maps'?t('visual_review_ctf_and_climb'):t('recognising_what_pictures_show');
  const others=[...(score===item.score?[]:[{title:review,score:item.score,
    note:kind==='maps'?t('always_the_same_files_reviewed_once_they'):t('also_the_pictures_you_have_not_reviewed')}]),
    ...(weak?[{title:t('categories_from_before_mostly_automatic'),note:t('this_is_the_agreement'),score:weak}]:[])];
  return <div className="space-y-4">
    <section className="space-y-2 rounded-lg border border-cyan-900 bg-cyan-950/25 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold text-cyan-100">{score===owner?t('test_on_your_categories'):review}</h3>
          {!!score.total&&<p className="text-zinc-300">{t('correct_correct_of_total',{correct:score.correct,total:score.total})}</p>}
        </div>
        {!!score.total&&<strong className="text-2xl tabular-nums text-cyan-200">{percent(score.correct,score.total)}</strong>}
      </div>
      {!score.matched&&!!score.total&&<p className="text-zinc-400">{item.previousTime?
        t('there_are_no_common_examples'):t('this_is_the_first_measurement_after')}</p>}
      {item.previousTime&&score.matched&&<p className="text-zinc-400">
        {t('compared_with_date_only_examples_count',{date:date(item.previousTime)})}
      </p>}
      {score===owner&&<p className="text-zinc-400">{t('only_categories_you_gave')}</p>}
    </section>
    <Scores score={score} kind={kind}/>
    <div className="border-t border-zinc-700 pt-3 leading-relaxed">
      <h3 className="font-semibold text-white">{t('what_went_into_this_training_run')}</h3>
      <p className="text-zinc-300">{kind==='maps'?t('usable_maps',{n:item.used.toLocaleString(locale)}):
        t('pictures_analysed',{n:item.used.toLocaleString(locale)})}
        {' · '}{t('changed_reviews',{n:item.changes})}</p>
      {!!item.topics.length&&<p>{t('categories_in_edited_files')} · {item.topics.slice(0,6).map(x=>category(kind,x.label)+' × '+x.count).join(' · ')}</p>}
      {kind==='scenery'&&<p className="text-zinc-300">{t('similar_graphics_using_your_examples',{n:item.transfers??0})}</p>}
      <p className="mt-1 text-zinc-400">{kind==='maps'?
        t('whole_map_families_are_set_aside'):
        t('every_picture_of_the_test_is_guessed')}</p>
      {score.total<30&&score.total>0&&<p className="text-amber-200">{t('there_are_few_examples_some_single')}</p>}
    </div>
    <div className="space-y-2">
      {others.map(({title,note,score:s})=>!!s.total&&<details key={title} className="rounded-md border border-zinc-700 p-3">
        <summary className="cursor-pointer font-semibold text-cyan-100">{title} · {s.correct}/{s.total} · {percent(s.correct,s.total)}</summary>
        <p className="mb-3 mt-2 text-zinc-400">{note}</p>
        <Scores score={s} kind={kind}/>
      </details>)}
      {!owner&&<p className="text-zinc-400">{t('there_is_no_separate_test_on_your_own')}</p>}
    </div>
  </div>;
}

export default function TrainingResults({initial,onClose}:{initial:ResultKind;onClose:()=>void}){
  const [kind,setKind]=useState(initial);
  const [history,setHistory]=useState<TrainingHistory>();
  const [failed,setFailed]=useState(false);
  const [selection,select]=useState(0);
  const area=useRef<HTMLDivElement>(null);
  const backdrop=useModalDismiss(true,onClose);
  useEffect(()=>{
    const controller=new AbortController();
    async function read(){
      if(document.hidden)return;
      try{
        const res=await fetch('/api/admin/generator/results',{signal:controller.signal});
        if(!res.ok)throw Error();
        const data:TrainingHistory=await res.json();
        if(!controller.signal.aborted){setHistory(data);setFailed(false);}
      }catch{if(!controller.signal.aborted)setFailed(true);}
    }
    void read();
    const id=window.setInterval(read,20000);
    return ()=>{controller.abort();window.clearInterval(id);};
  },[]);
  const list=history?.[kind],item=list?.find(r=>r.time===selection)??list?.[0];
  useEffect(()=>{
    if(item)acknowledge(kind,item.time);
    area.current?.scrollTo(0,0);
  },[kind,item?.time]);
  return createPortal(<div {...backdrop} aria-label={t('training_results')} onClick={e=>{e.stopPropagation();backdrop.onClick(e);}}
    className="fixed inset-0 z-[160] flex items-center justify-center bg-black/75 p-2 text-xs leading-relaxed text-zinc-200 sm:p-5">
    <div className="flex max-h-[94dvh] w-full max-w-[650px] flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
      <header className="space-y-3 border-b border-zinc-700 p-4">
        <div className="flex items-center gap-2">
          <ChartNoAxesCombined className="text-cyan-300" size={18}/><h2 className="text-sm font-bold text-white">{t('training_results')}</h2>
          <button type="button" onClick={onClose} className="ml-auto rounded p-1 hover:bg-zinc-700" aria-label={t('close')}><X size={18}/></button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap rounded-md bg-zinc-950 p-1">{learningSections.map(k=><button type="button" key={k}
            className="rounded px-3 py-1 font-semibold text-zinc-400 hover:text-white aria-pressed:bg-cyan-950 aria-pressed:text-cyan-200"
            aria-pressed={kind===k} onClick={()=>{setKind(k);select(0);}}>{kindLabel(k)}</button>)}</div>
          {item&&<select aria-label={t('training_history')} className="max-w-full rounded border border-zinc-700 bg-zinc-950 p-2 tabular-nums"
            value={item.time} onChange={e=>select(Number(e.target.value)===list?.[0].time?0:Number(e.target.value))}>
            {list?.map(r=>{const s=headline(r);return <option key={r.time} value={r.time}>{date(r.time)}{s.total?' · '+percent(s.correct,s.total):''}</option>;})}
          </select>}
        </div>
      </header>
      <div className="min-h-0 overflow-y-auto p-4 sm:p-5" ref={area}>
          {failed&&<p role="alert" className="text-amber-300">{t('training_results_are_unavailable')}</p>}
          {item?<Report key={kind+item.time} kind={kind} item={item}/>:!failed&&<p>{history?t('the_first_report_will_appear_after'):t('loading')}</p>}
      </div>
    </div>
  </div>,document.body);
}
