import { useState, type KeyboardEvent } from 'react';
import { Star } from 'lucide-react';
import type { OwnerRecord } from '@shared/apiTypes';
import { locale, t, tName } from '../i18n';

export const starValues = [1,2,3,4,5];
export const starNumber = (n:number) => n.toLocaleString(locale,{maximumFractionDigits:1});

/** The owner's stars where they are only shown. Pointing at them says what he gave. */
export function StarsShown({value,size}:{value?:number;size:number}) {
  const says=value?t('Your rating: {n} ★',{n:starNumber(value)}):t('You have not rated this map yet.');
  return <span role="img" aria-label={says} title={says} className="flex items-center">
    {starValues.map(n=><span key={n} aria-hidden className="relative">
      <Star size={size} className={(value??0)>=n-.5?'text-amber-300':'text-zinc-700'}/>
      {(value??0)>=n-.5&&<span className="absolute left-0 top-0 overflow-hidden text-amber-300"
        style={{width:value!>=n?size:size/2,height:size}}><Star size={size} fill="currentColor"/></span>}
    </span>)}
  </span>;
}

/** The owner's word on a map beside its name: his stars, his category and whether he excluded it */
export function RecordShown({record:{rating,category,excluded}={},size,always}:{record?:OwnerRecord;size:number;
  /** Shows also that a map has no stars */
  always?:boolean}) {
  return <>
    {(always||!!rating)&&<StarsShown value={rating} size={size}/>}
    {category&&<span className="truncate text-emerald-300">{tName(category)}</span>}
    {excluded&&<span className="truncate text-rose-300">{t('Excluded from training')}</span>}
  </>;
}

/** Five stars in half steps: the left half of a star sets n − 0.5, the right half sets n. For the keyboard they are one stop:
 * left and right go from value to value, Enter gives the stars. */
export function StarPicker({value,size,label,onPick,tight}:{value:number;size:number;label:string;onPick:(n:number)=>void;
  /** Close together, for the rows of the library */
  tight?:boolean}) {
  const [hover,setHover]=useState(0);
  const [focused,setFocused]=useState(0);
  const shown=hover||value,stop=focused||value||.5;
  const walk=(e:KeyboardEvent<HTMLDivElement>)=>{
    const step=e.key==='ArrowRight'?.5:e.key==='ArrowLeft'?-.5:0;
    if(!step||e.altKey||e.ctrlKey||e.metaKey)return;
    e.preventDefault();
    e.currentTarget.querySelectorAll('button')[Math.min(5,Math.max(.5,stop+step))*2-1].focus();
  };
  // Pointing at the stars says what he gave, and what a click there gives instead
  const says=(n:number)=>!value?t('Rate {n} out of 5',{n:starNumber(n)}):t('Your rating: {n} ★',{n:starNumber(value)})+(n===value?'':' · '+t('a click here gives {n} ★',{n:starNumber(n)}));
  return <div role="group" aria-label={label} className="flex items-center" onMouseLeave={()=>setHover(0)} onKeyDown={walk}>
    {starValues.map(n=><span key={n} className={'relative inline-flex '+(tight?'px-px py-0.5':'p-1')}>
      <Star size={size} aria-hidden className={shown>=n-.5?'text-amber-300':'text-zinc-500'}/>
      {shown>=n-.5&&<span aria-hidden className={'pointer-events-none absolute overflow-hidden text-amber-300 '+(tight?'left-px top-0.5':'left-1 top-1')}
        style={{width:shown>=n?size:size/2,height:size}}><Star size={size} fill="currentColor"/></span>}
      {[n-.5,n].map((v,i)=><button key={v} type="button" title={says(v)}
        aria-label={t('Rate {n} out of 5',{n:starNumber(v)})} aria-pressed={value===v} tabIndex={v===stop?0:-1}
        className={'absolute inset-y-0 w-1/2 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-200 '+(i?'right-0':'left-0')}
        onMouseEnter={()=>setHover(v)} onFocus={()=>{setHover(v);setFocused(v);}} onBlur={()=>{setHover(0);setFocused(0);}}
        onClick={()=>{setHover(0);onPick(v);}}/>)}
    </span>)}
  </div>;
}
