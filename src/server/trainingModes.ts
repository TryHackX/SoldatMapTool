import type { MapIndexEntry } from '../shared/apiTypes';
import { extraMode, LOW_TRAINING_CONFIDENCE, type ExtraMode, type SuggestedMode, type TrainingLabel, type TrainingMode } from '../shared/trainingLabels';
import { hazardShare, loadable } from './climbCollections';
import { sampleMode } from './generatorSamples';
import { recogniser } from './trainingSuggestions';

/** Review hints can be broader than the evidence admitted for training.
 * The sports group also contains football, pong and maze maps. */
export function extraCandidate(entry:MapIndexEntry):ExtraMode|undefined {
  const {modeGroupId:group,baseName}=entry;
  if(group==='sports_fun'||group==='ctf'||group==='other'||group==='hns_zombie'){
    if(/^(ctf_)?(db|dodge|dodgeball)_/i.test(baseName))return 'db';
    if(/^(ctf_)?(vol|vlk|volley|volleyball)_/i.test(baseName))return 'volleyball';
    if(/^(ctf_)?kb_/i.test(baseName))return 'kb';
    if(/^(ctf_)?hns_/i.test(baseName))return 'hns';
    if(/^(ctf_)?(zombie|zomb|zm|ze|zrpg)_/i.test(baseName))return 'zombie';
    if(/^(ctf_)?(rpg|hex)_/i.test(baseName))return 'rpg';
  }
  if(group==='ctf'){
    if(/^ctf_(sniper|snip|ls)_/i.test(baseName))return 'sniper';
    if(/^ctf_(knife|kn|m79|law|saw|chainsaw)_/i.test(baseName))return 'weapon_arena';
    if(/^ctf_(fb|foot|ball|pong)_/i.test(baseName))return 'sports_fun';
  }
  return extraMode(group)?group:undefined;
}

/** Prefix leads need supporting gameplay evidence before becoming weak
 * targets. Neither filenames nor group IDs are inputs to the network. */
export function sourceSuggestion(entry: MapIndexEntry):SuggestedMode|undefined {
  const mode = sampleMode(entry);
  if (!loadable(entry)) return mode;
  const teams = entry.spawnTeamCounts;
  const lead=extraCandidate(entry);
  if(lead&&teams[1]&&teams[2]&&entry.polygonCount>=12){
    if(lead==='db'&&entry.polyTypeCounts[2]>0&&entry.polyTypeCounts[0]>0)return 'db';
    if(lead==='inf'&&teams[5]&&teams[6])return 'inf';
    if(lead==='htf'&&teams[14])return 'htf';
    if(lead==='sniper'&&entry.polyWidth>entry.polyHeight*2&&entry.polyTypeCounts[2]>0)return 'sniper';
  }
  if (mode || entry.modeGroupId !== 'rscs') return mode;
  if (!teams[1] || !teams[2] || entry.polygonCount < 40 || entry.startJetGame > 120) return;
  if (hazardShare(entry) > .08) return;
  const flags = teams[5] && teams[6];
  if (entry.activePropCount >= (flags ? 24 : 80)) return 'rscs' as const;
}

/** The mode of a map with the owner's label for it. */
export type ModeOf=(entry:MapIndexEntry,label:TrainingLabel|undefined)=>TrainingMode;
/** The one answer to "which mode does this map count for?": in the training of the Map AI and of the scenery, among the
 * maps that give layouts, and in the star estimates. The owner's category always wins, then what the file name and the
 * markers suggest. Many a climb map is called ctf_ and has the flags of one, so there the recogniser is asked: a map it
 * takes for a climb never counts for another mode, and for none when the recogniser is unsure. The recogniser itself is
 * not trained with this, it would learn from its own answers. */
export function modeReader(dir:string):ModeOf {
  let recognise:ReturnType<typeof recogniser>|undefined;
  try { recognise=recogniser(dir); }
  catch(error) { console.warn('The map recognition cannot be read. The modes of maps without a category come from their names only.',error); }
  return (entry,label)=>{
    if(label?.mode)return label.mode;
    const mode=sourceSuggestion(entry)??'other';
    if(mode==='climb')return mode;
    const seen=recognise?.(entry);
    return seen?.mode!=='climb'?mode:seen.confidence>=LOW_TRAINING_CONFIDENCE?'climb':'other';
  };
}
