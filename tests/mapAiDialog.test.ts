import test from 'node:test';
import assert from 'node:assert/strict';
import { all, click, get, press, render, serve, settle, type } from './dom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  defaultMapAiFileName, MAP_AI_FEW_MAPS, MAP_AI_MIN_MAPS, MAP_AI_MODES, validMapAiRequest, type MapAiDrawing, type MapAiMode, type MapAiModelInfo,
} from '../src/shared/mapgen/api';
import type { AssembleReport } from '../src/shared/mapgen/assemble';
import { createEmptyMap } from '../src/shared/emptyMap';
import { serializePms, soldatCrc32, type PmsMapData } from '../src/shared/pmsParser';
import {
  buildMapAiRequest, checkMapAiDrawing, cleanBaseName, DEFAULT_MAP_AI_CONTROLS, defaultMapAiMode,
  mapAiCustomSizeProblem, mapAiLayoutNote, mapAiModeChoices, mapAiStatusText, mapAiWarnings, newMapAiRequestId, randomMapAiSeed, type MapAiControls,
} from '../src/client/editor/mapAiClient';
import { EditorNewMapModal, finishedMap } from '../src/client/editor/components/EditorNewMapModal';
import { botPathsWanted, drawOnPlanOf, joinDrawings, mapAiSession, newMapAiSession, type Drawn } from '../src/client/editor/mapAiSession';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import { mapAiReportLine } from '../src/client/editor/components/MapAiDrawings';
import { fitMapView } from '../src/client/editor/components/MapAiPreview';
import { createMapClassifier } from '../src/shared/prefixUtils';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import { extraCandidate } from '../src/server/trainingModes';
import { EditorDocument } from '../src/client/editor/EditorDocument';
import { probableMode } from '../src/client/editor/choiceHistory';

const model=(modes:MapAiModelInfo['modes']):MapAiModelInfo=>({created:'2026-12-20',modes,maps:0,rated:0});

test('the mode list offers only what the model can draw, flags thin modes and picks a sensible default',()=>{
  const choices=mapAiModeChoices(model({
    ctf:{maps:900,liked:140},climb:{maps:MAP_AI_FEW_MAPS-1,liked:3},other:{maps:5000,liked:900},
    trenchwars:{maps:MAP_AI_MIN_MAPS-1,liked:0},inf:{maps:MAP_AI_MIN_MAPS,liked:1},symmetric:{maps:MAP_AI_FEW_MAPS,liked:20},
  }));
  // Training-category order; 'other' and modes under the minimum are left out.
  assert.deepEqual(choices.map(c=>c.mode),['ctf','symmetric','climb','inf']);
  assert.deepEqual(choices.map(c=>c.few),[false,false,true,true]);
  assert.deepEqual(choices[0],{mode:'ctf',maps:900,liked:140,few:false});
  assert.equal(defaultMapAiMode(choices),'ctf');
  assert.equal(defaultMapAiMode(choices.filter(c=>c.mode!=='ctf')),'symmetric');
  assert.equal(defaultMapAiMode([]),undefined);
  assert.deepEqual(mapAiModeChoices(undefined),[]);
  assert.deepEqual(mapAiModeChoices(model({})),[]);
});

const controls=(patch:Partial<MapAiControls>={}):MapAiControls=>({...DEFAULT_MAP_AI_CONTROLS,seed:1234,...patch});

test('the request follows the controls and always passes the server check',()=>{
  const requestId=newMapAiRequestId();
  assert.match(requestId,/^[A-Za-z0-9_-]{8,64}$/);
  const plain=buildMapAiRequest(controls(),{requestId,likedMaps:140});
  assert.deepEqual(plain,{requestId,mode:'ctf',seed:1234,count:1,size:'auto',symmetric:undefined,scenery:'auto',detail:'normal',
    taste:'liked',guidance:3,layout:'library',layoutDetail:'normal'});
  assert.ok(validMapAiRequest(JSON.parse(JSON.stringify(plain))));

  // Too few rated maps: the taste checkbox is off whatever the control says.
  assert.equal(buildMapAiRequest(controls(),{requestId,likedMaps:19}).taste,'any');
  assert.equal(buildMapAiRequest(controls({liked:false}),{requestId,likedMaps:500}).taste,'any');

  const custom=buildMapAiRequest(controls({size:'custom',width:99999,height:100.4,symmetric:'yes',scenery:'rich',detail:'high',
    count:4,guidance:7.3,seed:-5}),{requestId,likedMaps:0});
  assert.deepEqual(custom.size,[16000,256]);
  assert.equal(custom.symmetric,'yes');
  assert.equal(custom.guidance,6);
  assert.equal(custom.seed,0);
  assert.equal(custom.count,4);
  assert.ok(validMapAiRequest(JSON.parse(JSON.stringify(custom))));
  assert.equal(buildMapAiRequest(controls({guidance:2.7}),{requestId,likedMaps:0}).guidance,2.5);

  // The map a drawing follows decides the symmetry, so a wish for it goes only with a drawing from nothing.
  assert.equal(buildMapAiRequest(controls({symmetric:'yes'}),{requestId,likedMaps:0}).symmetric,undefined);
  assert.equal(buildMapAiRequest(controls({symmetric:'yes',basis:'free'}),{requestId,likedMaps:0}).symmetric,'yes');
  // Staying close to an example: the example decides size and symmetry.
  const source={mapId:'maps/ctf_Ash',name:'ctf_Ash'};
  const like=buildMapAiRequest(controls({basis:'map',use:'near',strength:35,size:'large',symmetric:'no'}),{requestId,likedMaps:0,source});
  assert.deepEqual(like.like,{mapId:'maps/ctf_Ash',strength:.35});
  assert.equal(like.size,undefined);
  assert.equal(like.symmetric,undefined);
  assert.ok(validMapAiRequest(JSON.parse(JSON.stringify(like))));
  assert.equal(buildMapAiRequest(controls({basis:'map',use:'near',strength:5}),{requestId,likedMaps:0,source}).like?.strength,.1);
  assert.equal(buildMapAiRequest(controls({basis:'map',use:'near',strength:100}),{requestId,likedMaps:0,source}).like?.strength,.95);
  // Only the plan of a map, or of a drawing with its style: size and symmetry come from it as well.
  const plan=buildMapAiRequest(controls({basis:'map',size:'large',symmetric:'no',layout:'loose'}),{requestId,likedMaps:0,source});
  assert.deepEqual([plan.plan,plan.layoutDetail,plan.like,plan.size,plan.symmetric],[{mapId:'maps/ctf_Ash'},'loose',undefined,undefined,undefined]);
  const drawing=buildMapAiRequest(controls({basis:'map',style:true}),{requestId,likedMaps:0,source:{drawing:'request-1-0',name:'ctf_ai_1'}});
  assert.deepEqual(drawing.plan,{drawing:'request-1-0',style:true});
  for(const request of [plan,drawing])assert.ok(validMapAiRequest(JSON.parse(JSON.stringify(request))));
  for(const wrong of [{},{mapId:''},{drawing:'../x'},{mapId:'a',drawing:'request-1-0'},null,'x'])assert.equal(validMapAiRequest({...plain,plan:wrong}),false,JSON.stringify(wrong));
});

test('a custom size outside the range blocks Generate instead of being changed quietly',()=>{
  const custom={size:'custom' as const,width:3200,height:1800};
  assert.equal(mapAiCustomSizeProblem(custom,'rated'),undefined);
  assert.equal(mapAiCustomSizeProblem({...custom,width:100},'rated'),'range');
  assert.equal(mapAiCustomSizeProblem({...custom,width:16100},'rated'),'range');
  assert.equal(mapAiCustomSizeProblem({...custom,height:Number.NaN},'rated'),'range');
  assert.equal(mapAiCustomSizeProblem({...custom,width:16000,height:3937},'rated'),'total');
  assert.equal(mapAiCustomSizeProblem({...custom,width:16000,height:3936},'rated'),undefined);
  // Hidden fields never block: another size choice, or the example decides the size
  assert.equal(mapAiCustomSizeProblem({...custom,size:'auto',width:100},'rated'),undefined);
  assert.equal(mapAiCustomSizeProblem({...custom,width:100},'map'),undefined);
});

test('a rated layout that fell back to a three-star map or to none is said under the drawing',()=>{
  const rated={layout:'library'} as const,plan={plan:{mapId:'ctf_ash'}};
  assert.deepEqual(mapAiLayoutNote(rated,'ctf_ash',5),{warn:false,text:'Layout after ctf_ash'});
  assert.deepEqual(mapAiLayoutNote(rated,'ctf_ash',4),{warn:false,text:'Layout after ctf_ash'});
  assert.equal(mapAiLayoutNote(rated,'ctf_ash',3)?.warn,true);
  assert.match(mapAiLayoutNote(rated,'ctf_ash',3)!.text,/ctf_ash, rated 3 ★/);
  assert.equal(mapAiLayoutNote(rated)?.warn,true);
  assert.match(mapAiLayoutNote(rated)!.text,/Drawn from nothing: no rated map/);
  assert.deepEqual(mapAiLayoutNote(plan,'ctf_ash'),{warn:false,text:'Layout after ctf_ash'});
  assert.match(mapAiLayoutNote(plan)!.text,/the chosen map is too large/);
  // A free drawing or one close to an example never asked for a layout
  assert.equal(mapAiLayoutNote({layout:'free'}),undefined);
  assert.equal(mapAiLayoutNote({}),undefined);
});

test('a new map keeps the layout of a rated map unless the request already says what it is to be like',()=>{
  const requestId=newMapAiRequestId();
  const plain=buildMapAiRequest(controls(),{requestId,likedMaps:140});
  assert.deepEqual([plain.layout,plain.layoutDetail],['library','normal']);
  const close=buildMapAiRequest(controls({layout:'close'}),{requestId,likedMaps:140});
  assert.deepEqual([close.layout,close.layoutDetail],['library','close']);
  const free=buildMapAiRequest(controls({basis:'free'}),{requestId,likedMaps:140});
  assert.deepEqual([free.layout,free.layoutDetail],['free',undefined]);
  // A size in units cannot be the size of a layout map as well.
  assert.equal(buildMapAiRequest(controls({size:'custom',layout:'close'}),{requestId,likedMaps:140}).layout,'free');
  const like=buildMapAiRequest(controls({basis:'map',use:'near'}),{requestId,likedMaps:0,source:{mapId:'maps/ctf_Ash',name:'ctf_Ash'}});
  assert.deepEqual([like.layout,like.layoutDetail],[undefined,undefined]);
  for(const request of [plain,close,free,like])assert.ok(validMapAiRequest(JSON.parse(JSON.stringify(request))));
  assert.equal(validMapAiRequest({...plain,layout:'copy'}),false);
  assert.equal(validMapAiRequest({...plain,layoutDetail:'exact'}),false);
  // Only a string names a detail: an array that reads as one, or an object that cannot, is refused without throwing.
  for(const layoutDetail of [['normal'],{toString:0},{toString:()=>'normal'},4,null,'toString','__proto__'])
    assert.equal(validMapAiRequest({...plain,layoutDetail}),false,JSON.stringify(layoutDetail));
});

test('all Map AI file names round-trip through the library groups and training prefix rules',()=>{
  const classifier=createMapClassifier();
  const groups:Record<MapAiMode,string>={
    ctf:'ctf',symmetric:'dm',climb:'climb',trenchwars:'trenchwars',other:'other',rscs:'rscs',
    db:'sports_fun',inf:'inf',htf:'htf',sniper:'sniper',hns:'hns_zombie',zombie:'hns_zombie',rpg:'hns_zombie',
    weapon_arena:'weapon_arena',sports_fun:'sports_fun',realistic:'realistic',volleyball:'sports_fun',kb:'kb',
  };
  for(const mode of MAP_AI_MODES){
    const baseName=defaultMapAiFileName(mode,123);
    const group=classifier.classify(baseName).modeGroupId;
    assert.equal(group,groups[mode],baseName);
    const candidate=extraCandidate({modeGroupId:group,baseName} as MapIndexEntry);
    assert.equal(candidate??(group==='dm'?'symmetric':group),mode,baseName);
  }
});

test('a drawing carries its lesson mode even with a conflicting custom name and library hint',()=>{
  for(const mapAiMode of ['rscs','symmetric','climb','ctf','trenchwars','volleyball'] as const){
    const doc=new EditorDocument({map:createEmptyMap(),initialBaseName:'ctf_custom',mapAiMode});
    assert.equal(doc.getSnapshot().mapAiMode,mapAiMode);
    assert.equal(probableMode(doc.getSnapshot(),'climb'),mapAiMode==='volleyball'?'other':mapAiMode);
  }
});

test('every proposed name fits the 16 characters old server tools show and still holds the whole seed',t=>{
  let drawn=0;
  t.mock.method(Math,'random',()=>drawn);
  for(drawn of [0,.5,1-Number.EPSILON]){
    const seed=randomMapAiSeed();
    for(const mode of MAP_AI_MODES){
      const name=defaultMapAiFileName(mode,seed);
      assert.ok(name.length<=16&&name.endsWith('_'+seed)||name==='ai_'+seed,name);
    }
  }
});

test('file names and the finished map',()=>{
  assert.equal(defaultMapAiFileName('ctf',42),'ctf_ai_42');
  assert.equal(defaultMapAiFileName('symmetric',7),'dm_ai_7');
  assert.equal(defaultMapAiFileName('climb',2147483646),'ctf_kz_ai_2147483646');
  assert.ok(defaultMapAiFileName('weapon_arena',2147483646).length<=32);
  assert.equal(cleanBaseName(' ctf_x.pms ','fallback'),'ctf_x');
  assert.equal(cleanBaseName('a:b?c','fallback'),'a_b_c');
  assert.equal(cleanBaseName('   ','fallback'),'fallback');

  const drawn=createEmptyMap({title:'Soldat Map Studio AI',texture:'default.bmp'});
  const created=finishedMap(drawn,'A long description that goes past the PMS header limit');
  assert.equal(created.mapName.length,38);
  assert.equal(created.crc32,soldatCrc32(serializePms(created)));
  assert.notEqual(drawn.mapName,created.mapName);
});

const report=(patch:Partial<AssembleReport>={}):AssembleReport=>({polygons:1500,regions:10,tolerance:1.5,steiner:0,shades:0,dropped:0,specks:3,steps:0,
  starts:12,flags:2,yellowFlags:0,pickups:4,props:80,scenery:20,colliders:0,missingPictures:0,barredProps:0,unsupportedProps:0,coveringProps:0,movedSpawns:0,droppedSpawns:0,texture:'default.bmp',
  textureBend:0,texturePlaced:0,plainBent:0,smeared:0,...patch});

test('report warnings are plain advice',()=>{
  assert.deepEqual(mapAiWarnings(report(),'ctf'),[]);
  assert.deepEqual(mapAiWarnings(report({missingPictures:3,droppedSpawns:1}),'ctf'),[
    '3 scenery pictures are not on this computer and were left out','1 start point was inside rock and was left out']);
  assert.deepEqual(mapAiWarnings(report({starts:0,flags:2}),'ctf'),['No start points. Add them in the editor.']);
  for(const mode of ['ctf','trenchwars','rscs','inf'] as const)
    assert.deepEqual(mapAiWarnings(report({flags:1}),mode),['This mode needs an Alpha and a Bravo flag. Add the missing ones in the editor.']);
  assert.deepEqual(mapAiWarnings(report({flags:0}),'symmetric'),[]);
  assert.deepEqual(mapAiWarnings(report({flags:1}),'climb'),[]);
  assert.deepEqual(mapAiWarnings(report({flags:0}),'climb'),['A climb map needs a flag at the finish. Add one in the editor.']);
  // Hold the Flag is played for the yellow flag, not for team flags.
  assert.deepEqual(mapAiWarnings(report({flags:0}),'htf'),['Hold the Flag needs the yellow flag. Add it in the editor.']);
  assert.deepEqual(mapAiWarnings(report({flags:0,yellowFlags:1}),'htf'),[]);
  // A drawing that came out as a copy of a library map says so. An ordinary distance says nothing.
  assert.deepEqual(mapAiWarnings(report(),'ctf',.02),['The terrain is almost the same as a map in your library. Another seed gives a new one.']);
  assert.deepEqual(mapAiWarnings(report(),'ctf',.2),[]);
  // A map that did not fit its polygons says so. Outlines loosened by a pixel or so do not show.
  assert.deepEqual(mapAiWarnings(report({tolerance:5.0625}),'ctf'),[]);
  assert.deepEqual(mapAiWarnings(report({tolerance:7.59375}),'ctf'),[
    'This map is too large or too busy for the chosen polygon detail, so its outlines were simplified. High polygon detail or a smaller size keeps more of its shapes.']);
  // A map for editing by hand is simple on purpose.
  assert.deepEqual(mapAiWarnings(report({tolerance:20}),'ctf',undefined,'hand'),[]);
});

test('the line under a drawn map counts the yellow flag too',()=>{
  const flagsOf=(line:string)=>line.split(' · ').at(-1);
  assert.equal(flagsOf(mapAiReportLine(report({flags:0,yellowFlags:1}),7)),'1 flag');
  assert.equal(flagsOf(mapAiReportLine(report({flags:2,yellowFlags:0}),7)),'2 flags');
  assert.equal(flagsOf(mapAiReportLine(report({flags:2,yellowFlags:1}),7)),'3 flags');
  assert.equal(flagsOf(mapAiReportLine(report({flags:0,yellowFlags:0}),7)),'0 flags');
  assert.match(mapAiReportLine(report(),7),/^Seed 7 · 1500 polygons · /);
});

test('the dialog offers the AI map and a blank map, and says why the AI cannot draw',()=>{
  const html=renderToStaticMarkup(createElement(EditorNewMapModal,{open:true,onClose:()=>{},availableTextures:['default.bmp'],
    onCreateMap:()=>{}}));
  assert.match(html,/<button type="button" aria-pressed="true"[^>]*>.*?AI map<\/button>/);
  assert.match(html,/Blank map/);
  assert.match(html,/Checking the Map AI…/);
  assert.match(html,/value="Soldat Map Studio AI"/);
  // Nothing is drawn yet, so there is nothing to create.
  assert.match(html,/<button type="submit" disabled=""/);
  assert.equal(renderToStaticMarkup(createElement(EditorNewMapModal,{open:false,onClose:()=>{},availableTextures:[],onCreateMap:()=>{}})),'');

  assert.match(mapAiStatusText(null,true),/Could not reach the Map AI/);
  assert.match(mapAiStatusText({state:'no-model'},false),/has not been trained yet/);
  assert.match(mapAiStatusText({state:'training'},false),/graphics card/);
  assert.match(mapAiStatusText({state:'python'},false),/Python and PyTorch/);
  assert.equal(mapAiStatusText({state:'ready'},false),'');
});

test('the preview fits the whole map into its box',()=>{
  const wide=fitMapView({left:-1000,top:-200,width:2000,height:400},400,300);
  assert.ok(wide.width>=2000&&wide.height>=400);
  assert.ok(Math.abs(wide.width/wide.height-4/3)<1e-9);
  assert.ok(Math.abs(wide.left+wide.width/2)<1e-9&&Math.abs(wide.top+wide.height/2)<1e-9);
  const tall=fitMapView({left:0,top:0,width:500,height:3000},400,300);
  assert.ok(tall.height>=3000&&tall.width>=500);
  assert.ok(Math.abs(tall.width/tall.height-4/3)<1e-9);
});

const pmsOf=(title:string)=>Buffer.from(serializePms(createEmptyMap({title}))).toString('base64');
const libraryMap=(id:string)=>({id,baseName:id,crc32:1,hasThumbnail:true});
/** A Map AI that is installed and draws at once. `fail` makes the next drawing fail. With `kept` the server keeps what
 * it draws, as the program does; `library` are the maps the search finds, `excluded` one of them. */
/** `checked`: what the server found out about the maps of the kept drawings, by id. */
function drawingServer(kept?:MapAiDrawing[],library:string[]=[],excluded='',checked:Record<string,unknown>={}) {
  const asked:Record<string,unknown>[]=[],state={fail:false,state:'ready'},told:string[]=[];
  const again=(id:string)=>({detail}:{detail?:string})=>{
    const drawing=kept?.find(d=>d.id===id);
    told.push(id+' '+(detail??'as it was'));
    if(!drawing)return Response.json({error:'This drawing is not kept any more.'},{status:404});
    if(detail)drawing.detail=detail as MapAiDrawing['detail'];
    return {detail:drawing.detail,report:report({polygons:drawing.detail==='hand'?300:1500}),pmsBase64:pmsOf('Again '+drawing.detail)};
  };
  const of=(what:(id:string)=>(body:never)=>unknown,part:string)=>Object.fromEntries((['old-one-0','old-one-1','old-two-0','map-0','map-1']).map(id=>
    ['POST /api/editor/map-ai/drawings/'+id+'/'+part,what(id)]));
  const served=serve({
    ...of(again as never,'map'),...of(id=>()=>checked[id]??null,'check'),...of(id=>()=>{told.push(id+' opened');return {};},'opened'),...of(id=>()=>{told.push(id+' picture');return {};},'picture'),
    'GET /api/editor/map-ai/drawings':()=>kept?{drawings:kept}:Response.json({},{status:404}),
    'POST /api/maps/query':(body:{searchQuery?:string})=>({items:library.filter(id=>id.includes(body.searchQuery??'')).map(libraryMap)}),
    'POST /api/editor/map-ai/sources':(body:{ids:string[]})=>({sources:body.ids.map(id=>({mapId:id,mode:id.startsWith('ctf_kz')?'climb':'ctf',
      ...(id===excluded?{problem:'You excluded this map, so new maps do not follow it either.'}:{})}))}),
    'GET /api/editor/map-ai':()=>({state:state.state,model:state.state==='no-model'?undefined:model({ctf:{maps:900,liked:140},climb:{maps:300,liked:40}})}),
    'GET /api/editor/map-ai/progress':null,
    'POST /api/editor/scenery-corrections/draft':{},
    'POST /api/editor/map-ai/generate':(body:unknown)=>{
      const request=body as {seed:number;count:number};
      asked.push(body as Record<string,unknown>);
      if(state.fail)return Response.json({error:'No memory left.'},{status:500});
      return {seconds:3,device:'cuda',maps:Array.from({length:request.count},(_,i)=>({seed:request.seed+i,report:report(),
        pmsBase64:Buffer.from(serializePms(createEmptyMap({title:'Drawing '+(request.seed+i)}))).toString('base64')}))};
    },
  });
  return {asked,state,told,restore:served.restore};
}
const openWindow=(props:Partial<Parameters<typeof EditorNewMapModal>[0]>={})=>render(createElement(EditorNewMapModal,
  {open:true,onClose:()=>{},availableTextures:['default.bmp'],onCreateMap:()=>{},...props}));
const createButton=()=>get('button',/^(Create and open in the editor|Discard changes and create)$/) as HTMLButtonElement;
const nameField=()=>(get('field','File name (without .pms)') as HTMLInputElement).value;
/** A list by the label above it: its own text would be all its choices. */
const list=(label:string)=>all('field').filter(field=>field.closest('label')?.textContent?.startsWith(label)) as HTMLSelectElement[];
const earlier=()=>{const strip=document.querySelector('[role=group][aria-label="Drawn earlier"]');return strip?all('button',undefined,strip):[];};

test('a saved project is opened from the window for new maps',async t=>{
  const ai=drawingServer(),calls:string[]=[];
  t.after(ai.restore);
  await openWindow({onClose:()=>{calls.push('close');},onOpenProject:()=>{calls.push('open');}});
  await click(get('button','Open project file'));
  assert.deepEqual(calls,['close','open']);
});

test('drawn maps and the settings outlive another drawing, a failed one and the window itself',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  const ai=drawingServer();
  t.after(ai.restore);
  const first=await openWindow();
  await settle();
  await type(list('Game mode')[0],'climb');
  await click(get('button','2'));
  await click(get('button','Generate'));
  await settle();
  const seed=ai.asked[0].seed as number;
  assert.equal(all('button',/^Variant/).length,2);
  assert.equal(nameField(),'ctf_kz_ai_'+seed);
  assert.deepEqual(earlier(),[]);

  // A failed drawing takes nothing away, and the map can still be created.
  ai.state.fail=true;
  await click(get('button','Generate'));
  await settle();
  assert.match(document.body.textContent!,/No memory left\./);
  assert.equal(all('button',/^Variant/).length,2);
  assert.equal(createButton().disabled,false);

  ai.state.fail=false;
  await click(get('button','Generate'));
  await settle();
  assert.equal(earlier().length,2);
  assert.notEqual(nameField(),'ctf_kz_ai_'+seed);
  await first.close();

  // Opened again: same settings, same maps, and an earlier one can be taken.
  const created:{mapName:string;name:string}[]=[];
  await openWindow({onCreateMap:made=>created.push({mapName:made.map.mapName,name:made.initialBaseName})});
  await settle();
  assert.equal(list('Game mode')[0].value,'climb');
  assert.equal(get('button','2').getAttribute('aria-pressed'),'true');
  assert.equal(earlier().length,2);
  await click(get('button','Climb · Seed '+(seed+1)));
  assert.equal(get('button','Variant 2 · seed '+(seed+1)).getAttribute('aria-pressed'),'true');
  await click(createButton());
  assert.deepEqual(created,[{mapName:'Soldat Map Studio AI',name:'ctf_kz_ai_'+(seed+1)}]);
  assert.equal(ai.asked.length,3);
});

test('the layout follows a rated map, the selected map or nothing, and symmetry is offered only for nothing',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  const ai=drawingServer();
  t.after(ai.restore);
  await openWindow({referenceMap:{id:'maps/ctf_Ash',baseName:'ctf_Ash'} as never});
  await settle();
  const draw=async()=>{await click(get('button','Generate'));await settle();return ai.asked.at(-1)!;};
  const basis=list('Base the layout on')[0];
  assert.equal(list('Symmetry').length,0);
  await type(get('slider',/^How closely to follow it/),'2');
  let sent=await draw();
  assert.deepEqual([sent.layout,sent.layoutDetail,sent.like,sent.symmetric],['library','close',undefined,undefined]);

  // The map selected in the library is offered first: its plan, or all of it with some changes.
  await type(basis,'map');
  await settle();
  assert.equal(list('Symmetry').length,0);
  assert.equal(list('Size')[0].disabled,true);
  sent=await draw();
  assert.deepEqual([sent.layout,sent.plan,sent.layoutDetail,sent.like,sent.size],[undefined,{mapId:'maps/ctf_Ash'},'close',undefined,undefined]);
  await click(get('checkbox','Take its style and colours too'));
  sent=await draw();
  assert.deepEqual(sent.plan,{mapId:'maps/ctf_Ash',style:true});
  await click(get('button','The whole map, changed a little'));
  await type(get('slider',/^How closely to follow it/),'80');
  sent=await draw();
  assert.deepEqual([sent.layout,sent.plan,sent.like,sent.size],[undefined,undefined,{mapId:'maps/ctf_Ash',strength:.2},undefined]);

  await type(basis,'free');
  assert.equal(all('slider',/^How closely to follow it/).length,0);
  await type(list('Symmetry')[0],'yes');
  sent=await draw();
  assert.deepEqual([sent.layout,sent.like,sent.symmetric],['free',undefined,'yes']);
});

test('the open map can be saved first, and the drawings wait meanwhile',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  const ai=drawingServer();
  t.after(ai.restore);
  const calls:string[]=[];
  const props={hasUnsavedChanges:true,onSaveFirst:()=>calls.push('save'),onClose:()=>calls.push('close')};
  const page=await openWindow(props);
  await settle();
  await click(get('button','Generate'));
  await settle();
  await click(get('button','Save first'));
  assert.deepEqual(calls,['save']);
  assert.equal(all('button',/^Variant/).length,1);
  await page.rerender(createElement(EditorNewMapModal,{open:true,availableTextures:[],onCreateMap:()=>{},...props,hasUnsavedChanges:false}));
  assert.equal(all('button','Save first').length,0);
  assert.equal(createButton().textContent,'Create and open in the editor');
  await press('Escape');
  assert.deepEqual(calls,['save','close']);
});

test('without a trained model the window opens on the blank map and says what a training needs',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  const ai=drawingServer();
  t.after(ai.restore);
  ai.state.state='no-model';
  await openWindow();
  await settle();
  assert.equal(get('button','Blank map').getAttribute('aria-pressed'),'true');
  assert.equal(createButton().disabled,false);
  // A tab the user chose stays.
  await click(get('button','AI map'));
  await click(get('button','Retry'));
  await settle();
  assert.equal(get('button','AI map').getAttribute('aria-pressed'),'true');
  assert.match(document.body.textContent!,/needs Python with PyTorch, a strong graphics card/);
});

test('an earlier drawing waits as a still picture of what its preview showed',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  const ai=drawingServer();
  t.after(ai.restore);
  const swap=(owner:object,name:string,fake:unknown)=>{
    const real=Object.getOwnPropertyDescriptor(owner,name);
    Object.defineProperty(owner,name,{value:fake,configurable:true,writable:true});
    t.after(()=>{if(real)Object.defineProperty(owner,name,real);else Reflect.deleteProperty(owner,name);});
  };
  const blank=():object=>new Proxy({},{get:(_,key)=>key==='getExtension'?()=>null:key==='getParameter'?()=>8192:key==='createLinearGradient'?()=>({addColorStop(){}}):()=>({}),set:()=>true});
  swap(HTMLCanvasElement.prototype,'getContext',blank);
  swap(HTMLCanvasElement.prototype,'toDataURL',()=>'data:image/jpeg;base64,AAAA');
  const times:unknown[]=[];
  for(const [name,fake] of Object.entries({loadMap:async()=>true,render:(_:unknown,__:unknown,options?:{time?:number})=>{times.push(options?.time);},destroy(){},
    hasAnimations:()=>false,hasNextPicture:()=>false,isContextLost:()=>false}))swap(SoldatWebGLRenderer.prototype,name,fake);
  swap(globalThis,'ResizeObserver',class{
    constructor(private readonly seen:(entries:unknown[])=>void){}
    observe(){this.seen([{contentRect:{width:640,height:400}}]);}
    unobserve(){} disconnect(){}
  });
  await openWindow();
  await settle();
  await click(get('button','Generate'));
  await settle(60);
  assert.ok(times.some(time=>typeof time==='number'),'the GIFs of the drawing move');
  await click(get('button','Generate'));
  await settle(60);
  assert.equal(earlier().length,1);
  assert.equal(earlier()[0].querySelector('img')?.getAttribute('src'),'data:image/jpeg;base64,AAAA');
});

const keptDrawing=(id:string,more:Partial<MapAiDrawing>={}):MapAiDrawing=>({id,at:'2026-12-24T1'+(id.includes('two')?2:1)+':00:00Z',seed:40+Number(id.at(-1)),
  request:{requestId:id.slice(0,-2),mode:'climb',seed:40,scenery:'light',guidance:2,taste:'any'},detail:'normal',seconds:20,device:'card',...more});

test('the drawings of the last days wait after a restart and get another number of polygons without being drawn again',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  const ai=drawingServer([keptDrawing('old-one-0',{opened:true}),keptDrawing('old-one-1',{savedAs:'ctf_kz_mine'}),keptDrawing('old-two-0')]);
  t.after(ai.restore);
  const created:{title:string;drawing?:string}[]=[];
  await openWindow({onCreateMap:made=>created.push({title:made.map.mapName,drawing:made.drawing})});
  await settle();
  assert.deepEqual(earlier().map(b=>b.getAttribute('aria-label')),['Climb · Seed 40','Climb · Seed 41 · Saved as ctf_kz_mine','Climb · Seed 40 · Opened in the editor']);
  assert.equal(createButton().disabled,true);

  // The two maps of one request are shown together.
  await click(earlier()[1]);
  await settle(20);
  assert.deepEqual(ai.told,['old-one-0 as it was','old-one-1 as it was']);
  assert.equal(all('button',/^Variant/).length,2);
  assert.equal(get('button','Variant 2 · seed 41').getAttribute('aria-pressed'),'true');
  const levels=()=>all('button',/^(Low|Usual|High|For editing by hand)$/).filter(b=>b.getAttribute('aria-pressed')==='true').map(b=>b.textContent);
  assert.deepEqual(levels(),['Usual','Usual']);
  await click(all('button','For editing by hand')[1]);
  await settle();
  assert.deepEqual(levels(),['Usual','For editing by hand']);
  assert.match(document.body.textContent!,/Seed 41 · 300 polygons/);
  await click(createButton());
  assert.deepEqual(created,[{title:'Soldat Map Studio AI',drawing:'old-one-1'}]);
  assert.deepEqual(ai.told.slice(2),['old-one-1 hand','old-one-1 opened']);
  assert.equal(ai.asked.length,0);
});

test('a map built over a drawing does not come from it, so it is no correction of it',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  const ai=drawingServer([keptDrawing('old-one-0')]);
  t.after(ai.restore);
  const laid:unknown[]=[];
  await openWindow({onUseAsOverlay:async({map,initialBaseName,...from},wish)=>{laid.push(from,wish);return true;}});
  await settle();
  await click(earlier()[0]);
  await settle(20);
  await click(get('button','Use as an overlay'));
  await click(get('menuitem','Only the picture'));
  await settle();
  assert.deepEqual(laid,[{mapAiMode:'climb'},{marks:false,here:false}]);
  assert.equal(ai.told.at(-1),'old-one-0 opened');
});

test('a drawing says whether all flags can be reached, marks the place, and is taken over with paths for bots unless they are not wanted',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  const ctf=(id:string)=>keptDrawing(id,{request:{requestId:id.slice(0,-2),mode:'ctf',seed:40}});
  const point=(index:number,connections:number[])=>({index,active:true,id:index,x:10*index,y:0,left:false,right:true,up:false,down:false,jetpack:false,pathNum:1,action:0,connections});
  const waypoints=[point(1,[2]),point(2,[])];
  let answer=(_:unknown)=>{};
  const checked:Record<string,unknown>={'old-one-0':{check:{detail:'normal',problems:[],moved:[[0,5,6]],points:2},waypoints},
    'old-one-1':{check:{detail:'normal',problems:[{what:'take',team:2,flag:5,x:-300,y:40},{what:'home',team:1,flag:6,x:-300,y:40}],points:0},waypoints:[]},
    'old-two-0':new Promise(done=>{answer=done;})};
  const ai=drawingServer([ctf('old-one-0'),ctf('old-one-1'),ctf('old-two-0')],[],'',checked);
  t.after(()=>{ai.restore();botPathsWanted.set(true);});
  const created:PmsMapData[]=[];
  await openWindow({onCreateMap:made=>created.push(made.map)});
  await settle();
  await click(earlier()[1]);
  await settle(30);
  const text=document.body.textContent!;
  assert.match(text,/Paths for bots with 2 points/);
  assert.match(text,/1 start point led nowhere and stands with another one of its team now/);
  assert.match(text,/All flags can be reached/);
  assert.match(text,/Bravo cannot reach the flag of Alpha/);
  assert.match(text,/Alpha cannot bring the flag of Bravo home/);
  await click(all('button',/^Variant/)[0]);
  await click(createButton());
  assert.deepEqual(created[0].waypoints.map(w=>[w.x,w.connections]),[[10,[2]],[20,[]]]);
  assert.equal(created[0].crc32,soldatCrc32(serializePms(created[0])));
  await click(get('checkbox',/^Paths for bots/));
  await click(createButton());
  assert.deepEqual(created[1].waypoints,[]);

  // Nothing waits for the check: the map can be taken before it is there
  await click(earlier()[0]);
  await settle(30);
  assert.match(document.body.textContent!,/Looking at the ways to the flags/);
  assert.equal(createButton().disabled,false);
  answer({check:{detail:'normal',points:0},waypoints:[]});
  await settle(30);
  assert.doesNotMatch(document.body.textContent!,/Looking at the ways|flags can be reached/,'nothing is said where nothing is known');
});

test('a drawing whose polygons another window changed meanwhile is asked about once, and gets nothing that belongs to the other map',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  let asked=0;
  const checked={get 'old-one-0'() { asked++;return {check:{detail:'low',problems:[],moved:[[0,5,6]],points:0},waypoints:[]}; }};
  const ai=drawingServer([keptDrawing('old-one-0',{request:{requestId:'old-one',mode:'ctf',seed:40}})],[],'',checked);
  t.after(()=>ai.restore());
  await openWindow();
  await settle();
  await click(earlier()[0]);
  await settle(60);
  assert.equal(asked,1);
  assert.doesNotMatch(document.body.textContent!,/Looking at the ways|flags can be reached|led nowhere/);
});

test('a check that fails says nothing about the map, and only a closed window ends it without an answer',async t=>{
  t.after(serve({'POST /api/editor/map-ai/drawings/old-one-0/check':()=>Response.json({},{status:500})} as never).restore);
  const d=keptDrawing('old-one-0',{request:{requestId:'old-one',mode:'ctf',seed:40}});
  assert.deepEqual(await checkMapAiDrawing(d),{check:{detail:'normal',points:0},waypoints:[]});
  await assert.rejects(checkMapAiDrawing(d,AbortSignal.abort()));
});

test('more like a drawing: its plan and its style with a new seed, or only small changes',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  const ai=drawingServer([keptDrawing('old-two-0')]);
  t.after(ai.restore);
  await openWindow();
  await settle();
  await click(earlier()[0]);
  await settle(20);
  await click(get('button',/^More like this/));
  await click(get('menuitem','New maps on the same plan'));
  await settle(20);
  const [plan]=ai.asked;
  assert.deepEqual([plan.mode,plan.plan,plan.scenery,plan.guidance,plan.taste,plan.like],['climb',{drawing:'old-two-0',style:true},'light',2,'any',undefined]);
  assert.notEqual(plan.seed,40);
  // The settings on the left say what was done, for the next press of Generate.
  assert.equal(list('Base the layout on')[0].value,'map');
  assert.match(document.body.textContent!,/ctf_kz_ai_40/);

  await click(get('button',/Climb · Seed 40/));
  await settle(20);
  await click(get('button',/^More like this/));
  await click(get('menuitem','Only small changes'));
  await settle(20);
  assert.deepEqual([ai.asked[1].like,ai.asked[1].plan],[{drawing:'old-two-0',strength:.3},undefined]);
});

test('any map of the library can be named as the plan, and an excluded one says why it cannot',async t=>{
  Object.assign(mapAiSession,newMapAiSession());
  const ai=drawingServer([],['ctf_Ash','ctf_kz_Up','ctf_Junk'],'ctf_Junk');
  t.after(ai.restore);
  const first=await openWindow();
  await settle();
  await type(list('Base the layout on')[0],'map');
  await settle(20);
  // Nothing is chosen yet: the search is open and nothing can be drawn.
  assert.equal((get('button','Generate') as HTMLButtonElement).disabled,true);
  const junk=get('button',/^ctf_Junk/) as HTMLButtonElement;
  assert.equal(junk.disabled,true);
  assert.match(junk.textContent!,/You excluded this map/);
  await type(get('field','Search for the map to follow'),'kz');
  await settle(300);
  assert.equal(all('button',/^ctf_(Ash|Junk)/).length,0);
  await click(get('button',/^ctf_kz_Up/));
  await settle(20);
  // The map brings its mode.
  assert.equal(list('Game mode')[0].value,'climb');
  await click(get('button','Generate'));
  await settle();
  assert.deepEqual([ai.asked[0].mode,ai.asked[0].plan],['climb',{mapId:'ctf_kz_Up'}]);
  await first.close();

  // From the details of a map: the window opens ready for it, and says at once when it is excluded.
  drawOnPlanOf(libraryMap('ctf_Junk') as never);
  await openWindow();
  await settle(20);
  assert.equal(list('Base the layout on')[0].value,'map');
  assert.match(document.body.textContent!,/You excluded this map, so new maps do not follow it either\. Choose another map\./);
  assert.equal((get('button','Generate') as HTMLButtonElement).disabled,true);
});

test('a drawing the program does not keep any more stays while the page is open, only its polygons stay as they are',()=>{
  const mine=[{...keptDrawing('old-one-0'),kept:true,pms:'a',report:report()},{...keptDrawing('old-two-0'),kept:true,pms:'b',report:report()},
    {...keptDrawing('old-one-1'),kept:true}] as Drawn[];
  const joined=joinDrawings(mine,[keptDrawing('old-two-0',{detail:'hand'}),keptDrawing('old-two-1')]);
  assert.deepEqual(joined.map(d=>[d.id,d.kept,d.pms]),[['old-one-0',false,'a'],['old-two-0',true,undefined],['old-two-1',true,undefined]]);
  assert.deepEqual(joinDrawings(mine,[keptDrawing('old-two-0')]).at(-1)?.pms,'b');
});
