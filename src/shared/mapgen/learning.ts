/** Whether a longer training of a network would have helped. */
import type { LearningCurve } from './api';
import type { TextKey } from '../i18n';

/** A network that got better by less than this share in the last third of its training stands still. In the long
 * trainings of December 2026 that third still brought 0.9 to 2.5 % on maps the networks had never learned from. */
export const STILL_LEARNING=.005;

/** The last third of the training says it: the steps get smaller towards the end, so who still gets better there
 * has not had enough of them. `unknown` and `known`: by what share the loss fell there on maps the network never
 * learned from, and on as many it learned from. Nothing while there are too few looks. */
export function learningTrend(curve:LearningCurve|undefined):{verdict:'longer'|'maps'|'network';unknown:number;known:number}|undefined {
  const end=curve?.at(-1)?.[0]??0,last=curve?.filter(([seconds])=>seconds>=end*2/3)??[];
  if(last.length<4)return;
  // Single looks go up and down a little.
  const mean=(rows:LearningCurve,at:1|2)=>rows.reduce((sum,row)=>sum+row[at],0)/rows.length;
  const few=Math.min(3,last.length>>1),gain=(at:1|2)=>1-mean(last.slice(-few),at)/mean(last.slice(0,few),at);
  const unknown=gain(1),known=gain(2);
  return {verdict:unknown>=STILL_LEARNING?'longer':known>=STILL_LEARNING?'maps':'network',unknown,known};
}
export const LEARNING_ADVICE={
  longer:'maps_it_never_learned_from_still_got',
  maps:'only_the_maps_it_knows_still_got_better',
  network:'nothing_got_better_any_more_in_the_last',
} as const satisfies Record<string,TextKey>;
