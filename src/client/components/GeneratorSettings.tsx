import { useEffect, useState, type ReactNode } from 'react';
import { Cpu, Play, Square } from 'lucide-react';
import { DEFAULT_AUTOMATIC_TRAINING, validAutomaticTraining, type GeneratorConfig, type GeneratorStatus } from '@shared/courseModel';
import { AutomaticTrainingPanel } from './AutomaticTrainingPanel';
import { MissingRatings } from './MissingRatings';
import { NewPictures } from './NewPictures';
import SceneryInbox from './SceneryInbox';
import type { TrainingMemory } from '@shared/visualModel';
import { locale, t, tp, tText, type TextKey } from '../i18n';
import { MODE_NAMES } from '@shared/trainingLabels';
import { MAP_AI_MODE_NAMES, MAP_AI_MODES, type MapAiLessonOf, type MapAiRefused, type MapAiRun, type MapAiUnfinished } from '@shared/mapgen/api';
import { Compared, Corrections, LearningCurves, Lessons, OtherMapAi, TestedModes, WaitingMapAi } from './MapAiModels';

type Request = (endpoint:string, options?:RequestInit) => Promise<GeneratorStatus>;
const field = 'mt-1 block w-full rounded-md border border-zinc-700 bg-zinc-950 p-2';
const trainingEndpoints={maps:'generator/train',visual:'generator/train-visual',mapAi:'generator/train-map-ai'};
const stepNames={pictures:'measuring_the_pictures',recognition:'map_recognition_2',
  autoencoder:'first_network',encode:'preparing_the_library',flow:'map_network',objects:'objects_network',lesson:'extra_lessons',
  drawings:'maps_from_both_models_to_compare',install:'installing'} satisfies Record<string,TextKey>;
const percent=(n:number)=>n.toLocaleString(locale,{style:'percent',maximumFractionDigits:2});

function TrainingBuffer({bank}:{bank?:TrainingMemory}){
  if(!bank||!Number.isFinite(bank.datasetMiB)||!Number.isFinite(bank.rows)||typeof bank.storage!=='string')return null;
  const gpu=bank.storage.startsWith('cuda-');
  const kind=bank.storage.endsWith('features')?t('calculations_kept'):bank.storage.endsWith('u8')?'uint8':'float32';
  return <div className="space-y-1 rounded-md bg-zinc-950/60 p-2 text-zinc-300">
    <p>{t('training_data')} · {bank.rows.toLocaleString(locale)} × {kind} · {bank.datasetMiB.toLocaleString(locale)} MiB {gpu?'VRAM':'RAM'}</p>
    {bank.gpuTotalMiB>0&&<p>{t('most_memory_of_the_graphics_card_in_use')} · {bank.peakReservedMiB} / {bank.gpuTotalMiB} MiB</p>}
  </div>;
}

/** A part of the administration that is opened when it is needed. */
export function Fold({title,note,children}:{title:string;note?:string;children:ReactNode}) {
  return <details className="rounded-lg border border-zinc-700 bg-zinc-950/60">
    <summary className="cursor-pointer px-3 py-2 text-sm font-bold">{title}{note&&<span className="font-normal text-amber-200"> · {note}</span>}</summary>
    <div className="space-y-3 px-3 pb-3">{children}</div>
  </details>;
}

/** What a model still holds of maps the owner excluded after it was trained, and how it forgets them. */
function Remembered({count,forget}:{count?:number;forget:string}) {
  if(count===undefined)return null;
  return <p className={count?'text-amber-200':'text-zinc-400'}>
    {t('excluded_maps_this_model_still_remembers',{n:count.toLocaleString(locale)})}{count>0&&'. '+forget}</p>;
}

/** A training whose first network is worse than the installed one: the owner says whether it goes on. */
function RefusedMapAi({refused,disabled,accept,discard}:{refused:MapAiRefused;disabled:boolean;accept:()=>void;discard:()=>void}) {
  const maps=Object.values(refused.compared)[0]?.maps;
  return <div role="alert" className="space-y-2 rounded-md border border-amber-600 p-2 text-amber-100">
    <p>{t('the_first_network_of_the_new_map_ai_came')}
      {maps!==undefined&&' '+tp(maps,'both_were_tested_on_the_same_maps')}</p>
    <div className="text-zinc-300"><Compared compared={refused.compared}/></div>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={disabled} onClick={accept} className="rounded-md border border-cyan-700 px-3 py-2 font-semibold text-cyan-100 hover:bg-cyan-900/50 disabled:opacity-50">
        {t('train_on_anyway_about_nine_and_a_half')}</button>
      <button type="button" disabled={disabled} className="rounded-md border border-zinc-600 px-3 py-2 hover:bg-zinc-800 disabled:opacity-50"
        onClick={discard}>{t('discard')}</button>
    </div>
  </div>;
}

type MapAiAnswer='train-map-ai?run=accept'|'train-map-ai?run=install'|'train-map-ai?run=swap'|`train-map-ai?run=lesson&mode=${MapAiLessonOf}`|
  'discard-map-ai'|'decline-map-ai'|`drop-lesson?mode=${MapAiLessonOf}`;
const runNames:Record<MapAiRun,TextKey>={continue:'train_further',clean:'completely_from_scratch',full:'from_scratch_the_first_network_stays'};
/** A training that was stopped or cut short: it goes on, or its files are deleted. */
function UnfinishedMapAi({unfinished:{at,run,lesson,step,changed,bytes},disabled,resume,discard}:{unfinished:MapAiUnfinished;disabled:boolean;resume:()=>void;discard:()=>void}) {
  const minutes=(seconds:number)=>Math.round(seconds/60).toLocaleString(locale);
  return <div role="status" className="space-y-2 rounded-md border border-cyan-600 p-2 text-cyan-50">
    <p><strong>{t('unfinished_training_of_time',{time:new Date(at).toLocaleString(locale,{dateStyle:'long',timeStyle:'short'})})}</strong> · {lesson?lesson==='corrections'?t('a_lesson_from_your_corrections'):t('extra_lessons_in_one_mode')+': '+t(MAP_AI_MODE_NAMES[lesson]):t(runNames[run])} · {
      !step?lesson?t('the_lessons_are_over_and_only'):t('everything_is_trained_only_the_drawings'):
      step.done?t('name_done_of_total_min',{name:t(stepNames[step.name]),done:minutes(step.done),total:minutes(step.total)}):t('next_name',{name:t(stepNames[step.name])})}</p>
    <p className="text-zinc-300">{t('it_learns_from_your_maps_and_ratings')}
      {!!changed&&' '+tp(changed,'you_have_changed_the_rating_or_category')}
      {step&&' '+t('from_maps_you_excluded_since_it_learns')}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={disabled} onClick={resume}
        className="flex items-center gap-1 rounded-md bg-cyan-700 px-3 py-2 font-semibold text-white hover:bg-cyan-600 disabled:opacity-50"><Play size={14}/>{t('finish_it')}</button>
      <button type="button" disabled={disabled} onClick={discard} className="rounded-md border border-zinc-600 px-3 py-2 hover:bg-zinc-800 disabled:opacity-50">
        {t('discard_frees_gb',{n:(bytes/1e9).toLocaleString(locale,{maximumFractionDigits:1})})}</button>
    </div>
  </div>;
}

/** Position inside the neural stage in progress, for the status line. */
export function trainingStepText(step:GeneratorStatus['step']) {
  return step?' · '+t(stepNames[step.name])+' '+Math.round(100*step.done/step.total)+'%':'';
}

/** The generator of the New map dialog: what is installed, and the button for its long training. */
export function MapAiTraining({status,disabled,train,decide}:{
  status?:GeneratorStatus;disabled:boolean;
  /** `beside`: although a finished Map AI waits. */
  train:(run:MapAiRun|'resume',beside:boolean)=>void;
  /** Everything that is no training from scratch or further, as the page asks the server for it. */
  decide:(what:MapAiAnswer)=>void;
}) {
  const info=status?.mapAi,refused=status?.mapAiRefused,unfinished=status?.mapAiUnfinished,waiting=status?.mapAiWaiting,other=status?.mapAiOther;
  const running=!!status?.trainingMapAi&&['scan','measure','train'].includes(status.stage);
  const blocked=!!refused||!!unfinished,locked=disabled||running||blocked;
  const begin=(run:MapAiRun)=>{
    if(waiting&&!window.confirm(t('a_finished_map_ai_still_waits')))return;
    train(run,!!waiting);
  };
  const throwAway=()=>{if(window.confirm(t('throw_this_training_away_to_get_it_back')))decide('discard-map-ai');};
  const modes=info?MAP_AI_MODES.filter(mode=>info.modes[mode]?.maps).map(mode=>({mode,...info.modes[mode]!})):[];
  return <section className="space-y-2 rounded-lg border border-cyan-700/60 bg-zinc-950/60 p-3 text-xs leading-relaxed">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-bold text-cyan-100">{t('map_ai')}</h3>
      <div className="flex flex-wrap items-center gap-2">
        {info&&<button type="button" disabled={locked} onClick={()=>begin('continue')}
          className="flex items-center gap-1 rounded-md bg-cyan-700 px-3 py-2 font-semibold hover:bg-cyan-600 disabled:opacity-50">
          <Play size={14}/>{t('train_further')}</button>}
        <button type="button" disabled={locked} onClick={()=>begin('clean')}
          className={(info?'border border-cyan-700 text-cyan-100 hover:bg-cyan-900/50':'bg-cyan-700 hover:bg-cyan-600')+' flex items-center gap-1 rounded-md px-3 py-2 font-semibold disabled:opacity-50'}>
          <Play size={14}/>{t(info?'completely_from_scratch':'train_the_map_ai')}</button>
      </div>
    </div>
    {unfinished&&<UnfinishedMapAi unfinished={unfinished} disabled={disabled} resume={()=>train('resume',false)} discard={throwAway}/>}
    {waiting&&<WaitingMapAi waiting={waiting} disabled={disabled||running} blocked={blocked} install={()=>decide('train-map-ai?run=install')} decline={()=>decide('decline-map-ai')}/>}
    {info&&<>
      <Remembered count={status?.remembered?.mapAi} forget={t('only_a_training_completely_from_scratch')}/>
      <p className="text-zinc-300">{t('train_further_about_four_hours_the_model')}</p>
      <p className="text-zinc-300">{t('completely_from_scratch_about_ten')}</p>
      <details>
        <summary className="cursor-pointer text-cyan-300">{t('more')}</summary>
        <p className="mt-1 text-zinc-400">{t('a_training_from_scratch_that_keeps')}</p>
        <button type="button" disabled={locked} onClick={()=>begin('full')}
          className="mt-1 flex items-center gap-1 rounded-md border border-zinc-600 px-3 py-2 hover:bg-zinc-800 disabled:opacity-50">
          <Play size={14}/>{t(runNames.full)}</button>
      </details>
    </>}
    <p className="text-zinc-300">{t('new_map_ai_map_draws_whole_maps')}</p>
    <details>
      <summary className="cursor-pointer text-cyan-300">{t('how_long_it_takes_and_what_is_kept')}</summary>
      <p className="text-zinc-400">{t('a_training_from_scratch_takes_about_ten')}</p>
      {info&&<p className="text-zinc-400">{t('at_its_end_the_installed_model')}</p>}
      {info&&<p className="text-zinc-400">{t('train_further_continues_the_two_long')}</p>}
    </details>
    {refused&&<RefusedMapAi refused={refused} disabled={disabled} accept={()=>decide('train-map-ai?run=accept')} discard={throwAway}/>}
    {running&&!status.paused&&<p role="status" className="text-cyan-100">{status.step?.name==='install'?t('installing_the_map_ai'):status.stage==='scan'?t('reading_the_maps_for_the_training'):
      status.stage==='measure'?status.step?.name==='pictures'?t('measuring_the_pictures_done_total',{done:status.done,total:status.total}):t('drawing_the_maps_for_the_training_done',{done:status.done,total:status.total}):
      t('training_the_map_ai')+trainingStepText(status.step)}</p>}
    {!running&&status?.mapAiFailure&&<p role="alert" className="break-words text-amber-100">
      {t('the_last_map_ai_training_ended_without')}
      <span className="mt-0.5 block text-zinc-400">{t('reason_from_the_trainer')} {tText(status.mapAiFailure)}</span>
      <span className="block text-zinc-500">{t('details_data_logs_training_date_log')}</span>
    </p>}
    {info?<>
      <p className="text-emerald-300">{info.hardware&&info.hardware+' · '}{new Date(info.created).toLocaleString(locale)}
        {info.hours!==undefined&&' · '+t('h_of_training',{n:info.hours.toLocaleString(locale)})}</p>
      <p>{t('learned_from_maps_maps_rated_of_them',{
        maps:info.maps.toLocaleString(locale),rated:info.rated.toLocaleString(locale),
        pictures:(info.pictures??0).toLocaleString(locale),textures:(info.textures??0).toLocaleString(locale)})}</p>
      {status?.mapAiPending!==undefined&&<p className={status.mapAiPending?'text-amber-200':'text-zinc-400'}>
        {t('maps_you_rated_or_recategorised_since',{n:status.mapAiPending.toLocaleString(locale)})}</p>}
      <details>
        <summary className="cursor-pointer text-cyan-300">{t('maps_per_game_mode')}</summary>
        <table className="mt-1 w-full text-right tabular-nums">
          <thead className="text-zinc-400"><tr><th className="text-left">{t('game_mode')}</th><th>{t('maps')}</th><th>{t('rated_4_or_more')}</th></tr></thead>
          <tbody>{modes.map(row=><tr key={row.mode} className="border-t border-zinc-800">
            <td className="py-0.5 text-left">{t(MAP_AI_MODE_NAMES[row.mode])}</td><td>{row.maps.toLocaleString(locale)}</td><td>{row.liked.toLocaleString(locale)}</td>
          </tr>)}</tbody>
        </table>
      </details>
      {info.scores&&<details>
        <summary className="cursor-pointer text-cyan-300">{t('checks_on_maps_the_networks_never_saw')}</summary>
        <p>{t('first_network_same_polygon_type_on_kind',{
          kind:percent(info.scores.kind),edge:percent(info.scores.edge),overlap:percent(info.scores.overlap),colour:percent(info.scores.colour)})}</p>
        <p>{t('map_network_error_on_maps_set_aside',{flow:info.scores.flow.toFixed(4)})}
          {info.scores.objects!==undefined&&' · '+t('objects_network_error_per_object',{n:info.scores.objects.toFixed(2)})}</p>
        <TestedModes tested={info.tested}/>
        <p className="text-zinc-400">{t('these_numbers_compare_trainings')}</p>
      </details>}
      {info.compared&&<details>
        <summary className="cursor-pointer text-cyan-300">{t('better_or_worse_than_the_map_ai_before')}</summary>
        <Compared compared={info.compared}/>
      </details>}
      <LearningCurves curves={info.curves}/>
      <Corrections count={status?.mapAiCorrections} info={info} disabled={locked||!!waiting} teach={()=>decide('train-map-ai?run=lesson&mode=corrections')} drop={()=>decide('drop-lesson?mode=corrections')}/>
      <Lessons info={info} disabled={locked||!!waiting} teach={mode=>decide(`train-map-ai?run=lesson&mode=${mode}`)} drop={mode=>decide(`drop-lesson?mode=${mode}`)}/>
      {other&&!waiting&&<OtherMapAi other={other} disabled={locked} swap={()=>decide('train-map-ai?run=swap')}/>}
    </>:status&&!running&&<p className="text-amber-200">{t('the_map_ai_is_not_trained_yet_new_map_ai')}</p>}
  </section>;
}

/** Only a signed-in answer carries the automatic training settings; a public one means the session has ended. */
export function adminSummary(s:GeneratorStatus):s is GeneratorStatus & Required<GeneratorConfig> {
  return !!s&&typeof s==='object'&&!!s.automatic;
}
const signedOutError=(e:unknown)=>(e as {status?:number})?.status===401;

export function GeneratorSettings({request,onSignedOut}:{request:Request;
  /** The session ended (expired, server restarted): the page goes back to signing in. */
  onSignedOut?:()=>void}) {
  const [artwork,setArtwork] = useState<'all'|'uncertain'>();
  const [status,setStatus] = useState<GeneratorStatus>();
  const [config,setConfig] = useState<Required<GeneratorConfig>>({device:'auto',automatic:DEFAULT_AUTOMATIC_TRAINING,installMapAi:false});
  const [dirty,setDirty] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [saved,setSaved] = useState(false);
  const training=status && ['scan','measure','train'].includes(status.stage);
  const running=training||status?.queue?.external;
  const missing=status?.queue?.missing;
  const cannotSave=busy||!status||!validAutomaticTraining(config.automatic);
  const changed=()=>{setSaved(false);setDirty(true);};
  useEffect(() => {
    if(busy)return;
    let active = true;
    const controller = new AbortController();
    let timer:number|undefined;
    const refresh = () => request('generator',{signal:controller.signal}).then(s => {
      if (!active) return;
      // A public answer has no automatic settings: showing its defaults would look like the owner's own
      if (!adminSummary(s)) { onSignedOut?.(); return; }
      setStatus(s);
      setError('');
      if (!dirty) setConfig({device:s.device,automatic:s.automatic,installMapAi:!!s.installMapAi});
    }).catch(e => {
      if (!active) return;
      if (signedOutError(e)) { onSignedOut?.(); return; }
      setError(e.message);
      timer = window.setTimeout(refresh,4000);
    });
    if (!status) void refresh();
    else timer = window.setTimeout(refresh,running?2000:15000);
    return () => {active=false;controller.abort();window.clearTimeout(timer);};
  }, [request,status,running,busy,dirty]);

  async function submit(train?:keyof typeof trainingEndpoints,run?:MapAiRun|'resume',beside=false) {
    setBusy(true);
    setSaved(false);
    setError('');
    try {
      const result = await request('generator',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(config)});
      setDirty(false);
      setStatus(result);
      if(train)setStatus(await request(trainingEndpoints[train]+(run?'?run='+run+(beside?'&beside=1':''):''),{method:'POST'}));
      setSaved(!train);
    } catch (e) {
      if (signedOutError(e)) onSignedOut?.();
      setError(e instanceof Error ? e.message : t('request_failed'));
    }
    finally { setBusy(false); }
  }
  async function ask(what:'cancel'|MapAiAnswer) {
    setBusy(true);
    setError('');
    try { setStatus(await request('generator/'+what,{method:'POST'})); }
    catch (e) {
      if (signedOutError(e)) onSignedOut?.();
      setError(e instanceof Error ? e.message : t('request_failed'));
    }
    finally { setBusy(false); }
  }
  const model = status?.model;
  const art=status?.visual;
  return <div className="space-y-3">
    {missing&&<MissingRatings missing={missing} onDone={()=>void request('generator').then(setStatus,(e:Error)=>setError(e.message))}/>}
    <MapAiTraining status={status} disabled={!!(cannotSave||running||missing)} train={(run,beside)=>void submit('mapAi',run,beside)} decide={what=>void ask(what)}/>
    {status?.paused&&<p role="status" className="text-xs text-amber-200">{t('the_training_is_paused_since_time_to_go',{
      time:new Date(status.paused).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'})})}</p>}
    {status?.cancellable&&<div>
      <button type="button" disabled={busy} onClick={()=>void ask('cancel')}
        className="flex items-center gap-1 rounded-md border border-amber-600 px-3 py-2 text-amber-200 hover:bg-zinc-800 disabled:opacity-50">
        <Square size={14}/>{t('cancel_training')}</button>
    </div>}
    {status?.queue?.external&&!status.paused&&<p role="status" className="text-xs text-cyan-300">{t('another_process_is_training_queued_work')}</p>}
    <div role="status" className="text-xs text-emerald-300">
      {error ? <span className="text-rose-300">{error} <button className="underline" onClick={()=>window.location.reload()}>{t('reload')}</button></span> :
        status?.queue?.external || status?.trainingMapAi ? null : training ? status.stage === 'scan' ? t('reading_the_maps_for_the_training') : status.trainingVisual?
          status.stage==='measure'?t('reading_images_and_maps_done_total',{done:status.done,total:status.total}):t('learning_what_pictures_look_like') : status.stage === 'measure' ?
          t('measuring_families_done_total',{done:status.done,total:status.total}) :
          t('training_on_examples',{n:status.done})+trainingStepText(status.step) :
          status?.cancelled ? !status.mapAiUnfinished&&<span className="text-amber-200">{t('training_stopped_finished_stages')}</span> :
          status?.stage==='failed' ?
          <span className="text-rose-300">{t('training_failed_check_pytorch_the_device')}</span> :
          status?.stage==='ready' && t('training_complete')}
    </div>
    <Fold title={t('recognising_categories')}>
      {model ? <div className="space-y-2 text-xs">
        <p className="flex items-center gap-1.5 text-emerald-300"><Cpu size={15}/>{t('trained_on_time',{time:new Date(model.created).toLocaleString(locale)})}</p>
        <Remembered count={status?.remembered?.maps} forget={t('the_next_map_training_forgets_them')}/>
        <details>
        <summary className="cursor-pointer text-cyan-300">{t('numbers_of_this_training')}</summary>
        <div className="mt-1 space-y-1 rounded bg-zinc-900 p-3 leading-relaxed">
          <strong>{t('map_recognition')} · {model.spatial.hardware}</strong>
          <p>{t('final_pass_used_of_total_maps',{used:model.spatial.used,total:model.spatial.scanned})} · {t('skipped')} {model.spatial.unreadable} · {t('excluded_2')} {model.spatial.excluded}</p>
          <p>{t('maps_you_rated_with_your_category_k',{n:model.spatial.rated,k:model.spatial.classified})}</p>
          <p>{t('parameters')} {model.spatial.params.toLocaleString(locale)} · {model.spatial.peakMiB} MiB VRAM · {model.spatial.seconds} s</p>
          <TrainingBuffer bank={model.spatial.trainingMemory}/>
          <p>{t('maps_in_the_training_without_a_prefix')} · DM {model.spatial.noPrefix?.symmetric??0} · Climb {model.spatial.noPrefix?.climb??0}</p>
          <details>
            <summary className="cursor-pointer text-cyan-300">{t('test_before_the_final_pass')}</summary>
            <p>{t('training')} {model.spatial.train} · {t('test')} {model.spatial.validation} · MSE {model.spatial.error.toFixed(4)} / {model.spatial.baseline.toFixed(4)}</p>
            {model.spatial.classifier && <p>{t('agreement_with_the_categories')} · {Object.entries(model.spatial.classifier).filter(([,pair])=>pair[1]>0).map(([m,pair])=>
              t(MODE_NAMES[m as keyof typeof MODE_NAMES]??MODE_NAMES.other)+' '+pair.join('/')).join(' · ')}</p>}
            <p className="text-zinc-400">{t('these_are_guesses_of_the_ai_and_can')}</p>
          </details>
          <p>{t('the_next_training_uses_your_ratings')}</p>
        </div>
        </details>
      </div> : status && !running && <p className="text-amber-200">{t('the_map_recognition_is_not_trained_yet')}</p>}
      <div>
        <button disabled={cannotSave||running||!!missing} className="flex items-center gap-1 rounded-md border border-zinc-600 px-3 py-2 hover:bg-zinc-800 disabled:opacity-50" onClick={()=>submit('maps')}><Play size={14}/>{t('train_the_recognition')}</button>
      </div>
      <p className="text-xs text-zinc-400">{t('the_training_reads_your_map_library')}</p>
    </Fold>
    <Fold title={t('pictures_scenery_textures_and_edges')}>
      <div className="space-y-2 text-xs leading-relaxed">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <button type="button" className="text-cyan-200 hover:underline" onClick={()=>setArtwork('uncertain')}>{t('review_pictures_the_ai_is_not_sure_about')}</button>
        <button type="button" className="text-cyan-200 hover:underline" onClick={()=>setArtwork('all')}>{t('look_through_all_pictures')}</button>
      </div>
      <NewPictures/>
      {artwork&&<SceneryInbox all={artwork==='all'} onClose={()=>setArtwork(undefined)}/>}
      {art&&<>
        {art.created&&<p className="text-emerald-300">{t('trained_on_time',{time:new Date(art.created).toLocaleString(locale)})}</p>}
        {art.reviewedScenery!==undefined&&<p>{t('scenery_corrections_similar_files',{
          n:art.reviewedScenery,k:art.learnedScenery??0,
        })}</p>}
        <Remembered count={status?.remembered?.scenery} forget={t('train_visual_ai_again_after_a_few')}/>
        <details><summary className="cursor-pointer text-cyan-300">{t('numbers_of_this_training')}</summary>
        <p>{art.hardware}</p>
        <p>{t('pictures_read')} · {art.decoded.reduce((a,b)=>a+b,0).toLocaleString(locale)} / {art.files.reduce((a,b)=>a+b,0).toLocaleString(locale)} · {t('places_measured_on_maps',{n:art.props.toLocaleString(locale)})}</p>
        <p>{t('pictures_in_the_training_files_found')} · {[t('scenery_2'),t('textures'),t('edges')].map((name,i)=>name+' '+(i===2&&art.semantic?art.semantic.pairedEdges:art.eligible[i]+(i===0?art.expanded??0:0)).toLocaleString(locale)+'/'+art.files[i].toLocaleString(locale)).join(' · ')}</p>
        {art.semantic&&<div className="space-y-1 rounded-md bg-cyan-950/25 p-2">
          <strong className="text-cyan-200">SigLIP · {art.semantic.resolution} × {art.semantic.resolution} · {art.semantic.device.toUpperCase()}</strong>
          <p>{t('scenes_by_role')} · {art.semantic.recognized.toLocaleString(locale)}</p>
          <p className="text-zinc-400">{t('the_scenery_list_looks_at_the_files')}</p>
          <p>{t('recognising_pictures_memory_in_use')} · {art.semantic.bankMiB.toLocaleString(locale)} MiB {art.semantic.storage==='cuda'?'VRAM':'RAM'}
            {art.semantic.device==='cuda'&&' · '+t('most_memory_of_the_graphics_card_in_use')+' '+art.semantic.reservedMiB.toLocaleString(locale)+' MiB'}</p>
          {!!art.semantic.local.held&&<p>{t('right_roles_on_pictures_set_aside')} · {art.semantic.local.matches} / {art.semantic.local.held}</p>}
        </div>}
        <p>{t('source_maps')} · {art.maps.toLocaleString(locale)} · {t('which_pictures_stand_together')} {art.linked??0}</p>
        <TrainingBuffer bank={art.trainingMemory}/>
        <p className="text-zinc-400">{t(art.semantic?'siglip_recognises_what_a_picture_shows':'the_training_uses_64_64_pictures')}</p>
        <details><summary className="cursor-pointer text-cyan-300">{t('test_before_the_final_pass')}</summary>
          <p>{t('parameters')} {(art.imageParams+art.contextParams).toLocaleString(locale)} · {art.peakMiB} MiB VRAM · {art.seconds} s</p>
          <p>{t('pictures_drawn_again_from_memory')} · MSE {art.imageMse.toFixed(4)} / {art.imageBaseline.toFixed(4)}</p>
          <p>{t('placement')} · MSE {art.placeMse.toFixed(4)} / {art.placeBaseline.toFixed(4)}</p>
          <p>{t('right_pairs_on_maps_set_aside')} · {(100*art.pairWin).toFixed(1)}% · {t('images_only')} {(100*art.imageWin).toFixed(1)}%</p>
          {art.novelPairs && art.novelWin!==undefined && art.novelImageWin!==undefined &&
            <p>{t('previously_unseen_pairs')} ({art.novelPairs.toLocaleString(locale)}) · {(100*art.novelWin).toFixed(1)}% · {t('images_only')} {(100*art.novelImageWin).toFixed(1)}%</p>}
          <p className="text-zinc-400">{t('compares_two_pictures_that_stand')}</p>
        </details>
        </details>
      </>}
      <p className="text-zinc-400">{t('this_is_a_training_of_its_own_it_learns')}</p>
      <button type="button" disabled={cannotSave||running||!!missing} onClick={()=>submit('visual')}
        className="flex items-center gap-1 rounded-md border border-zinc-600 px-3 py-2 font-semibold hover:bg-zinc-800 disabled:opacity-50">
        <Play size={14}/>{t('train_visual_ai')}</button>
      </div>
    </Fold>
    <Fold title={t('training_by_itself_and_the_graphics_card')} note={dirty?t('not_saved'):undefined}>
      <fieldset disabled={busy || running || !status} className="min-w-0" onChange={changed}>
        <label>{t('training_device')}
          <select className={field} value={config.device} onChange={e=>setConfig({...config,device:e.target.value as GeneratorConfig['device']})}>
            <option value="auto">{t('auto_cuda_or_cpu')}</option><option value="cuda">NVIDIA CUDA</option><option value="cpu">CPU</option>
          </select>
        </label>
      </fieldset>
      <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5 size-4 accent-emerald-500" checked={config.installMapAi} disabled={busy||!status}
        onChange={e=>{changed();setConfig({...config,installMapAi:e.target.checked});}}/>
        <span>{t('install_a_new_map_ai_by_itself_unless')}
          <span className="block text-zinc-400">{t('without_the_tick_both_models_draw')}</span></span></label>
      <AutomaticTrainingPanel value={config.automatic} queue={status?.queue} noPython={status?.noPython} dirty={dirty} disabled={busy||!status}
        active={training&&!status?.trainingMapAi?(status?.trainingVisual?'scenery':'maps'):undefined}
        update={automatic=>{changed();setConfig({...config,automatic});}}/>
      <div className="flex items-center gap-2">
        <button disabled={cannotSave} className="rounded-md bg-emerald-700 px-3 py-2 font-semibold hover:bg-emerald-600 disabled:opacity-50" onClick={()=>submit()}>{t('save_settings')}</button>
        {saved&&<span role="status" className="text-xs text-emerald-300">{t('settings_saved')}</span>}
      </div>
    </Fold>
  </div>;
}
