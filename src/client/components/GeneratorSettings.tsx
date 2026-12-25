import { useEffect, useState, type ReactNode } from 'react';
import { Cpu, Play, Square } from 'lucide-react';
import { DEFAULT_AUTOMATIC_TRAINING, validAutomaticTraining, type GeneratorConfig, type GeneratorStatus } from '@shared/courseModel';
import { AutomaticTrainingPanel } from './AutomaticTrainingPanel';
import { MissingRatings } from './MissingRatings';
import { NewPictures } from './NewPictures';
import SceneryInbox from './SceneryInbox';
import type { TrainingMemory } from '@shared/visualModel';
import { locale, t, tp, tText } from '../i18n';
import { MODE_NAMES } from '@shared/trainingLabels';
import { MAP_AI_MODE_NAMES, MAP_AI_MODES, type MapAiMode, type MapAiRefused, type MapAiRun, type MapAiUnfinished } from '@shared/mapgen/api';
import { Compared, LearningCurves, Lessons, OtherMapAi, TestedModes, WaitingMapAi } from './MapAiModels';

type Request = (endpoint:string, options?:RequestInit) => Promise<GeneratorStatus>;
const field = 'mt-1 block w-full rounded-md border border-zinc-700 bg-zinc-950 p-2';
const trainingEndpoints={maps:'generator/train',visual:'generator/train-visual',mapAi:'generator/train-map-ai'};
const stepNames={pictures:'measuring the pictures',recognition:'map recognition',
  autoencoder:'first network',encode:'preparing the library',flow:'map network',objects:'objects network',lesson:'extra lessons',
  drawings:'maps from both models to compare',install:'installing'};
const percent=(n:number)=>n.toLocaleString(locale,{style:'percent',maximumFractionDigits:2});

function TrainingBuffer({bank}:{bank?:TrainingMemory}){
  if(!bank||!Number.isFinite(bank.datasetMiB)||!Number.isFinite(bank.rows)||typeof bank.storage!=='string')return null;
  const gpu=bank.storage.startsWith('cuda-');
  const kind=bank.storage.endsWith('features')?t('Calculations kept'):bank.storage.endsWith('u8')?'uint8':'float32';
  return <div className="space-y-1 rounded-md bg-zinc-950/60 p-2 text-zinc-300">
    <p>{t('Training data')} · {bank.rows.toLocaleString(locale)} × {kind} · {bank.datasetMiB.toLocaleString(locale)} MiB {gpu?'VRAM':'RAM'}</p>
    {bank.gpuTotalMiB>0&&<p>{t('Most memory of the graphics card in use')} · {bank.peakReservedMiB} / {bank.gpuTotalMiB} MiB</p>}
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
    {t('Excluded maps this model still remembers · {n}',{n:count.toLocaleString(locale)})}{count>0&&'. '+forget}</p>;
}

/** A training whose first network is worse than the installed one: the owner says whether it goes on. */
function RefusedMapAi({refused,disabled,accept,discard}:{refused:MapAiRefused;disabled:boolean;accept:()=>void;discard:()=>void}) {
  const maps=Object.values(refused.compared)[0]?.maps;
  return <div role="alert" className="space-y-2 rounded-md border border-amber-600 p-2 text-amber-100">
    <p>{t('The first network of the new Map AI came out worse than the installed one, so the training stopped before its long part. Nothing is lost, you decide.')}
      {maps!==undefined&&' '+tp(maps,'Both were tested on the same {n} map that neither learned from.','Both were tested on the same {n} maps that neither learned from.')}</p>
    <div className="text-zinc-300"><Compared compared={refused.compared}/></div>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={disabled} onClick={accept} className="rounded-md border border-cyan-700 px-3 py-2 font-semibold text-cyan-100 hover:bg-cyan-900/50 disabled:opacity-50">
        {t('Train on anyway (about nine and a half hours)')}</button>
      <button type="button" disabled={disabled} className="rounded-md border border-zinc-600 px-3 py-2 hover:bg-zinc-800 disabled:opacity-50"
        onClick={discard}>{t('Discard')}</button>
    </div>
  </div>;
}

type MapAiAnswer='train-map-ai?run=accept'|'train-map-ai?run=install'|'train-map-ai?run=swap'|`train-map-ai?run=lesson&mode=${MapAiMode}`|
  'discard-map-ai'|'decline-map-ai'|`drop-lesson?mode=${MapAiMode}`;
const runNames:Record<MapAiRun,string>={continue:'Train further',clean:'Completely from scratch',full:'From scratch, the first network stays'};
/** A training that was stopped or cut short: it goes on, or its files are deleted. */
function UnfinishedMapAi({unfinished:{at,run,lesson,step,changed,bytes},disabled,resume,discard}:{unfinished:MapAiUnfinished;disabled:boolean;resume:()=>void;discard:()=>void}) {
  const minutes=(seconds:number)=>Math.round(seconds/60).toLocaleString(locale);
  return <div role="status" className="space-y-2 rounded-md border border-cyan-600 p-2 text-cyan-50">
    <p><strong>{t('Unfinished training of {time}',{time:new Date(at).toLocaleString(locale,{dateStyle:'long',timeStyle:'short'})})}</strong> · {lesson?t('Extra lessons in one mode')+': '+t(MAP_AI_MODE_NAMES[lesson]):t(runNames[run])} · {
      !step?lesson?t('the lessons are over and only have to be judged'):t('everything is trained, only the drawings to compare are missing'):
      step.done?t('{name}: {done} of {total} min',{name:t(stepNames[step.name]),done:minutes(step.done),total:minutes(step.total)}):t('next: {name}',{name:t(stepNames[step.name])})}</p>
    <p className="text-zinc-300">{t('It learns from your maps and ratings of that day.')}
      {!!changed&&' '+tp(changed,'You have changed the rating or category of {n} map since. That counts from the next training.','You have changed the rating or category of {n} maps since. That counts from the next training.')}
      {step&&' '+t('From maps you excluded since it learns nothing more.')}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={disabled} onClick={resume}
        className="flex items-center gap-1 rounded-md bg-cyan-700 px-3 py-2 font-semibold text-white hover:bg-cyan-600 disabled:opacity-50"><Play size={14}/>{t('Finish it')}</button>
      <button type="button" disabled={disabled} onClick={discard} className="rounded-md border border-zinc-600 px-3 py-2 hover:bg-zinc-800 disabled:opacity-50">
        {t('Discard (frees {n} GB)',{n:(bytes/1e9).toLocaleString(locale,{maximumFractionDigits:1})})}</button>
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
    if(waiting&&!window.confirm(t('A finished Map AI still waits for your decision. It keeps waiting while the new training runs, and at its end the new one takes its place. Start the training?')))return;
    train(run,!!waiting);
  };
  const throwAway=()=>{if(window.confirm(t('Throw this training away? To get it back you would have to run all of it again.')))decide('discard-map-ai');};
  const modes=info?MAP_AI_MODES.filter(mode=>info.modes[mode]?.maps).map(mode=>({mode,...info.modes[mode]!})):[];
  return <section className="space-y-2 rounded-lg border border-cyan-700/60 bg-zinc-950/60 p-3 text-xs leading-relaxed">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-bold text-cyan-100">{t('Map AI')}</h3>
      <div className="flex flex-wrap items-center gap-2">
        {info&&<button type="button" disabled={locked} onClick={()=>begin('continue')}
          className="flex items-center gap-1 rounded-md bg-cyan-700 px-3 py-2 font-semibold hover:bg-cyan-600 disabled:opacity-50">
          <Play size={14}/>{t('Train further')}</button>}
        <button type="button" disabled={locked} onClick={()=>begin('clean')}
          className={(info?'border border-cyan-700 text-cyan-100 hover:bg-cyan-900/50':'bg-cyan-700 hover:bg-cyan-600')+' flex items-center gap-1 rounded-md px-3 py-2 font-semibold disabled:opacity-50'}>
          <Play size={14}/>{t(info?'Completely from scratch':'Train the Map AI')}</button>
      </div>
    </div>
    {unfinished&&<UnfinishedMapAi unfinished={unfinished} disabled={disabled} resume={()=>train('resume',false)} discard={throwAway}/>}
    {waiting&&<WaitingMapAi waiting={waiting} disabled={disabled||running} blocked={blocked} install={()=>decide('train-map-ai?run=install')} decline={()=>decide('decline-map-ai')}/>}
    {info&&<>
      <Remembered count={status?.remembered?.mapAi} forget={t('Only a training completely from scratch forgets them.')}/>
      <p className="text-zinc-300">{t('Train further: about four hours. The model keeps all it knows, also from maps you excluded later.')}</p>
      <p className="text-zinc-300">{t('Completely from scratch: about ten and a half hours. The model learns only from the maps you have now and forgets the excluded ones.')}</p>
      <details>
        <summary className="cursor-pointer text-cyan-300">{t('More')}</summary>
        <p className="mt-1 text-zinc-400">{t('A training from scratch that keeps the first network takes about nine and a half hours. That network stays while it knows most of your maps, and with it what it learned from maps you excluded later.')}</p>
        <button type="button" disabled={locked} onClick={()=>begin('full')}
          className="mt-1 flex items-center gap-1 rounded-md border border-zinc-600 px-3 py-2 hover:bg-zinc-800 disabled:opacity-50">
          <Play size={14}/>{t(runNames.full)}</button>
      </details>
    </>}
    <p className="text-zinc-300">{t('New map → AI map draws whole maps with three networks trained on your library: terrain, polygon colours, start points and flags, then sky, texture and scenery. Your categories choose the game mode and your stars steer the style.')}</p>
    <details>
      <summary className="cursor-pointer text-cyan-300">{t('How long it takes and what is kept')}</summary>
      <p className="text-zinc-400">{t('A training from scratch takes about ten and a half hours on a fast graphics card: one hour for the first network, six hours for the map network and three hours for the objects network. You can cancel at any time. The training then waits here until you finish it or discard it.')}</p>
      {info&&<p className="text-zinc-400">{t('At its end the installed model and the new one draw the same maps for you to compare, for three quarters of an hour at most. Nothing is installed before you have chosen.')}</p>}
      {info&&<p className="text-zinc-400">{t('Train further continues the two long networks from the installed model instead of starting them again: about four hours, and every such run adds to the earlier ones. A network can only come out better: it keeps what it started from unless it does better on maps it has never learned from. Rating maps, adding some or removing some is fine. When more than a fifth of the library has changed since the first network was trained, this button runs a full training instead, and the log says so.')}</p>}
    </details>
    {refused&&<RefusedMapAi refused={refused} disabled={disabled} accept={()=>decide('train-map-ai?run=accept')} discard={throwAway}/>}
    {running&&!status.paused&&<p role="status" className="text-cyan-100">{status.step?.name==='install'?t('Installing the Map AI…'):status.stage==='scan'?t('Reading the maps for the training…'):
      status.stage==='measure'?status.step?.name==='pictures'?t('Measuring the pictures · {done} / {total}',{done:status.done,total:status.total}):t('Drawing the maps for the training: {done} / {total}…',{done:status.done,total:status.total}):
      t('Training the Map AI')+trainingStepText(status.step)}</p>}
    {!running&&status?.mapAiFailure&&<p role="alert" className="break-words text-amber-100">
      {t('The last Map AI training ended without a new model. The installed one is unchanged.')}
      <span className="mt-0.5 block text-zinc-400">{t('Reason from the trainer:')} {tText(status.mapAiFailure)}</span>
      <span className="block text-zinc-500">{t('Details: data/logs/training-<date>.log')}</span>
    </p>}
    {info?<>
      <p className="text-emerald-300">{info.hardware&&info.hardware+' · '}{new Date(info.created).toLocaleString(locale)}
        {info.hours!==undefined&&' · '+t('{n} h of training',{n:info.hours.toLocaleString(locale)})}</p>
      <p>{t('Learned from {maps} maps, {rated} of them rated by you · {pictures} scenery pictures · {textures} textures',{
        maps:info.maps.toLocaleString(locale),rated:info.rated.toLocaleString(locale),
        pictures:(info.pictures??0).toLocaleString(locale),textures:(info.textures??0).toLocaleString(locale)})}</p>
      {status?.mapAiPending!==undefined&&<p className={status.mapAiPending?'text-amber-200':'text-zinc-400'}>
        {t('Maps you rated or recategorised since this training · {n}',{n:status.mapAiPending.toLocaleString(locale)})}</p>}
      <details>
        <summary className="cursor-pointer text-cyan-300">{t('Maps per game mode')}</summary>
        <table className="mt-1 w-full text-right tabular-nums">
          <thead className="text-zinc-400"><tr><th className="text-left">{t('Game mode')}</th><th>{t('Maps')}</th><th>{t('Rated 4★ or more')}</th></tr></thead>
          <tbody>{modes.map(row=><tr key={row.mode} className="border-t border-zinc-800">
            <td className="py-0.5 text-left">{t(MAP_AI_MODE_NAMES[row.mode])}</td><td>{row.maps.toLocaleString(locale)}</td><td>{row.liked.toLocaleString(locale)}</td>
          </tr>)}</tbody>
        </table>
      </details>
      {info.scores&&<details>
        <summary className="cursor-pointer text-cyan-300">{t('Checks on maps the networks never saw')}</summary>
        <p>{t('First network · same polygon type on {kind} of the pixels, {edge} next to outlines · terrain in the same place {overlap} · colour error {colour}',{
          kind:percent(info.scores.kind),edge:percent(info.scores.edge),overlap:percent(info.scores.overlap),colour:percent(info.scores.colour)})}</p>
        <p>{t('Map network · error on maps set aside for the test: {flow}',{flow:info.scores.flow.toFixed(4)})}
          {info.scores.objects!==undefined&&' · '+t('Objects network · error per object: {n}',{n:info.scores.objects.toFixed(2)})}</p>
        <TestedModes tested={info.tested}/>
        <p className="text-zinc-400">{t('These numbers compare trainings with each other. Whether a map is good is for you to judge in the New map dialog.')}</p>
      </details>}
      {info.compared&&<details>
        <summary className="cursor-pointer text-cyan-300">{t('Better or worse than the Map AI before it')}</summary>
        <Compared compared={info.compared}/>
      </details>}
      <LearningCurves curves={info.curves}/>
      <Lessons info={info} disabled={locked||!!waiting} teach={mode=>decide(`train-map-ai?run=lesson&mode=${mode}`)} drop={mode=>decide(`drop-lesson?mode=${mode}`)}/>
      {other&&!waiting&&<OtherMapAi other={other} disabled={locked} swap={()=>decide('train-map-ai?run=swap')}/>}
    </>:status&&!running&&<p className="text-amber-200">{t('The Map AI is not trained yet. New map → AI map stays empty until the first training has finished.')}</p>}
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
      setError(e instanceof Error ? e.message : t('Request failed.'));
    }
    finally { setBusy(false); }
  }
  async function ask(what:'cancel'|MapAiAnswer) {
    setBusy(true);
    setError('');
    try { setStatus(await request('generator/'+what,{method:'POST'})); }
    catch (e) {
      if (signedOutError(e)) onSignedOut?.();
      setError(e instanceof Error ? e.message : t('Request failed.'));
    }
    finally { setBusy(false); }
  }
  const model = status?.model;
  const art=status?.visual;
  return <div className="space-y-3">
    {missing&&<MissingRatings missing={missing} onDone={()=>void request('generator').then(setStatus,(e:Error)=>setError(e.message))}/>}
    <MapAiTraining status={status} disabled={!!(cannotSave||running||missing)} train={(run,beside)=>void submit('mapAi',run,beside)} decide={what=>void ask(what)}/>
    {status?.paused&&<p role="status" className="text-xs text-amber-200">{t('The training is paused since {time}. To go on, run scripts\\pause-training.ps1 with -Resume. Until then it cannot be cancelled.',{
      time:new Date(status.paused).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'})})}</p>}
    {status?.cancellable&&<div>
      <button type="button" disabled={busy} onClick={()=>void ask('cancel')}
        className="flex items-center gap-1 rounded-md border border-amber-600 px-3 py-2 text-amber-200 hover:bg-zinc-800 disabled:opacity-50">
        <Square size={14}/>{t('Cancel training')}</button>
    </div>}
    {status?.queue?.external&&!status.paused&&<p role="status" className="text-xs text-cyan-300">{t('Another process is training. Queued work will wait.')}</p>}
    <div role="status" className="text-xs text-emerald-300">
      {error ? <span className="text-rose-300">{error} <button className="underline" onClick={()=>window.location.reload()}>{t('Reload')}</button></span> :
        status?.queue?.external || status?.trainingMapAi ? null : training ? status.stage === 'scan' ? t('Reading the maps for the training…') : status.trainingVisual?
          status.stage==='measure'?t('Reading images and maps · {done} / {total}',{done:status.done,total:status.total}):t('Learning what pictures look like and where they stand…') : status.stage === 'measure' ?
          t('Measuring families · {done} / {total}',{done:status.done,total:status.total}) :
          t('Training on {n} examples…',{n:status.done})+trainingStepText(status.step) :
          status?.cancelled ? !status.mapAiUnfinished&&<span className="text-amber-200">{t('Training stopped. Finished stages are kept and the next run continues from them.')}</span> :
          status?.stage==='failed' ?
          <span className="text-rose-300">{t('Training failed. Check PyTorch, the device and the map collection. See the server log for details.')}</span> :
          status?.stage==='ready' && t('Training complete.')}
    </div>
    <Fold title={t('Recognising categories')}>
      {model ? <div className="space-y-2 text-xs">
        <p className="flex items-center gap-1.5 text-emerald-300"><Cpu size={15}/>{t('Trained on {time}',{time:new Date(model.created).toLocaleString(locale)})}</p>
        <Remembered count={status?.remembered?.maps} forget={t('The next map training forgets them.')}/>
        <details>
        <summary className="cursor-pointer text-cyan-300">{t('Numbers of this training')}</summary>
        <div className="mt-1 space-y-1 rounded bg-zinc-900 p-3 leading-relaxed">
          <strong>{t('Map recognition')} · {model.spatial.hardware}</strong>
          <p>{t('Final pass · {used} of {total} maps',{used:model.spatial.used,total:model.spatial.scanned})} · {t('Skipped')} {model.spatial.unreadable} · {t('Excluded')} {model.spatial.excluded}</p>
          <p>{t('Maps you rated · {n} · with your category · {k}',{n:model.spatial.rated,k:model.spatial.classified})}</p>
          <p>{t('Parameters')} {model.spatial.params.toLocaleString(locale)} · {model.spatial.peakMiB} MiB VRAM · {model.spatial.seconds} s</p>
          <TrainingBuffer bank={model.spatial.trainingMemory}/>
          <p>{t('Maps in the training without a prefix')} · DM {model.spatial.noPrefix?.symmetric??0} · Climb {model.spatial.noPrefix?.climb??0}</p>
          <details>
            <summary className="cursor-pointer text-cyan-300">{t('Test before the final pass')}</summary>
            <p>{t('Training')} {model.spatial.train} · {t('Test')} {model.spatial.validation} · MSE {model.spatial.error.toFixed(4)} / {model.spatial.baseline.toFixed(4)}</p>
            {model.spatial.classifier && <p>{t('Agreement with the categories of the maps')} · {Object.entries(model.spatial.classifier).filter(([,pair])=>pair[1]>0).map(([m,pair])=>
              t(MODE_NAMES[m as keyof typeof MODE_NAMES]??MODE_NAMES.other)+' '+pair.join('/')).join(' · ')}</p>}
            <p className="text-zinc-400">{t('These are guesses of the AI and can be wrong. Confirm or correct them under “Rate and sort” above the map list.')}</p>
          </details>
          <p>{t('The next training uses your ratings and the categories you confirmed. Maps without a rating count as usual.')}</p>
        </div>
        </details>
      </div> : status && !running && <p className="text-amber-200">{t('The map recognition is not trained yet.')}</p>}
      <div>
        <button disabled={cannotSave||running||!!missing} className="flex items-center gap-1 rounded-md border border-zinc-600 px-3 py-2 hover:bg-zinc-800 disabled:opacity-50" onClick={()=>submit('maps')}><Play size={14}/>{t('Train the recognition')}</button>
      </div>
      <p className="text-xs text-zinc-400">{t('The training reads your map library and replaces the installed model when it succeeds. You can leave this page.')}</p>
    </Fold>
    <Fold title={t('Pictures: scenery, textures and edges')}>
      <div className="space-y-2 text-xs leading-relaxed">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <button type="button" className="text-cyan-200 hover:underline" onClick={()=>setArtwork('uncertain')}>{t('Review pictures the AI is not sure about')}</button>
        <button type="button" className="text-cyan-200 hover:underline" onClick={()=>setArtwork('all')}>{t('Look through all pictures')}</button>
      </div>
      <NewPictures/>
      {artwork&&<SceneryInbox all={artwork==='all'} onClose={()=>setArtwork(undefined)}/>}
      {art&&<>
        {art.created&&<p className="text-emerald-300">{t('Trained on {time}',{time:new Date(art.created).toLocaleString(locale)})}</p>}
        {art.reviewedScenery!==undefined&&<p>{t('Scenery corrections · {n} · similar files updated · {k}',{
          n:art.reviewedScenery,k:art.learnedScenery??0,
        })}</p>}
        <Remembered count={status?.remembered?.scenery} forget={t('Train visual AI again: after a few minutes its suggestions come only from the other maps.')}/>
        <details><summary className="cursor-pointer text-cyan-300">{t('Numbers of this training')}</summary>
        <p>{art.hardware}</p>
        <p>{t('Pictures read')} · {art.decoded.reduce((a,b)=>a+b,0).toLocaleString(locale)} / {art.files.reduce((a,b)=>a+b,0).toLocaleString(locale)} · {t('Places measured on maps · {n}',{n:art.props.toLocaleString(locale)})}</p>
        <p>{t('Pictures in the training / files found')} · {[t('Scenery'),t('Textures'),t('Edges')].map((name,i)=>name+' '+(i===2&&art.semantic?art.semantic.pairedEdges:art.eligible[i]+(i===0?art.expanded??0:0)).toLocaleString(locale)+'/'+art.files[i].toLocaleString(locale)).join(' · ')}</p>
        {art.semantic&&<div className="space-y-1 rounded-md bg-cyan-950/25 p-2">
          <strong className="text-cyan-200">SigLIP · {art.semantic.resolution} × {art.semantic.resolution} · {art.semantic.device.toUpperCase()}</strong>
          <p>{t('Scenes by role')} · {art.semantic.recognized.toLocaleString(locale)}</p>
          <p className="text-zinc-400">{t('The scenery list looks at the files on the disk again and hides replaced ones, also a BMP that has a PNG beside it.')}</p>
          <p>{t('Recognising pictures: memory in use')} · {art.semantic.bankMiB.toLocaleString(locale)} MiB {art.semantic.storage==='cuda'?'VRAM':'RAM'}
            {art.semantic.device==='cuda'&&' · '+t('Most memory of the graphics card in use')+' '+art.semantic.reservedMiB.toLocaleString(locale)+' MiB'}</p>
          {!!art.semantic.local.held&&<p>{t('Right roles on pictures set aside for the test')} · {art.semantic.local.matches} / {art.semantic.local.held}</p>}
        </div>}
        <p>{t('Source maps')} · {art.maps.toLocaleString(locale)} · {t('Which pictures stand together')} {art.linked??0}</p>
        <TrainingBuffer bank={art.trainingMemory}/>
        <p className="text-zinc-400">{t(art.semantic?'SigLIP recognises what a picture shows. The 64 px model learns shapes and colours. The maps show which pictures stand together. Pictures that did not change are not calculated again.':'The training uses 64 × 64 pictures and measurements of the maps.')}</p>
        <details><summary className="cursor-pointer text-cyan-300">{t('Test before the final pass')}</summary>
          <p>{t('Parameters')} {(art.imageParams+art.contextParams).toLocaleString(locale)} · {art.peakMiB} MiB VRAM · {art.seconds} s</p>
          <p>{t('Pictures drawn again from memory')} · MSE {art.imageMse.toFixed(4)} / {art.imageBaseline.toFixed(4)}</p>
          <p>{t('Placement')} · MSE {art.placeMse.toFixed(4)} / {art.placeBaseline.toFixed(4)}</p>
          <p>{t('Right pairs on maps set aside for the test')} · {(100*art.pairWin).toFixed(1)}% · {t('Images only')} {(100*art.imageWin).toFixed(1)}%</p>
          {art.novelPairs && art.novelWin!==undefined && art.novelImageWin!==undefined &&
            <p>{t('Previously unseen pairs')} ({art.novelPairs.toLocaleString(locale)}) · {(100*art.novelWin).toFixed(1)}% · {t('Images only')} {(100*art.novelImageWin).toFixed(1)}%</p>}
          <p className="text-zinc-400">{t('Compares two pictures that stand together on a map with a random other one of the same kind.')}</p>
        </details>
        </details>
      </>}
      <p className="text-zinc-400">{t('This is a training of its own: it learns from the pictures and their places on your maps. Pictures that did not change are not calculated again.')}</p>
      <button type="button" disabled={cannotSave||running||!!missing} onClick={()=>submit('visual')}
        className="flex items-center gap-1 rounded-md border border-zinc-600 px-3 py-2 font-semibold hover:bg-zinc-800 disabled:opacity-50">
        <Play size={14}/>{t('Train visual AI')}</button>
      </div>
    </Fold>
    <Fold title={t('Training by itself, and the graphics card')} note={dirty?t('not saved'):undefined}>
      <fieldset disabled={busy || running || !status} className="min-w-0" onChange={changed}>
        <label>{t('Training device')}
          <select className={field} value={config.device} onChange={e=>setConfig({...config,device:e.target.value as GeneratorConfig['device']})}>
            <option value="auto">{t('Auto (CUDA or CPU)')}</option><option value="cuda">NVIDIA CUDA</option><option value="cpu">CPU</option>
          </select>
        </label>
      </fieldset>
      <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5 size-4 accent-emerald-500" checked={config.installMapAi} disabled={busy||!status}
        onChange={e=>{changed();setConfig({...config,installMapAi:e.target.checked});}}/>
        <span>{t('Install a new Map AI by itself, unless it tests clearly worse')}
          <span className="block text-zinc-400">{t('Without the tick both models draw the same maps at the end of a training and you choose.')}</span></span></label>
      <AutomaticTrainingPanel value={config.automatic} queue={status?.queue} noPython={status?.noPython} dirty={dirty} disabled={busy||!status}
        active={training&&!status?.trainingMapAi?(status?.trainingVisual?'scenery':'maps'):undefined}
        update={automatic=>{changed();setConfig({...config,automatic});}}/>
      <div className="flex items-center gap-2">
        <button disabled={cannotSave} className="rounded-md bg-emerald-700 px-3 py-2 font-semibold hover:bg-emerald-600 disabled:opacity-50" onClick={()=>submit()}>{t('Save settings')}</button>
        {saved&&<span role="status" className="text-xs text-emerald-300">{t('Settings saved.')}</span>}
      </div>
    </Fold>
  </div>;
}
