/** Mine only training families. The output is independent of every personal editor prefab. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { normalizeConfig } from '../../src/server/appConfig';
import { SoldatMapScanner } from '../../src/server/soldatScanner';
import { auditKey } from '../../src/server/climbCollections';
import { trainingLibrary } from '../../src/server/trainingStore';
import { computePropAabb, computePropCorners, parsePmsFull, type PmsMapData, type PmsPolygon } from '../../src/shared/pmsParser';
import { SOLDIER_COLLIDABLE_TYPES, SOLDIER_COLLISION } from '../../src/shared/soldatConstants';
import { segmentsIntersect } from '../../src/shared/polygonGeometry';
import { surfacesAt } from '../../src/shared/polygonGeometry';
import type { BuildingPrefab, BuildingLibrary } from '../../src/shared/buildingPrefabs';

const building=new Set(['base','wall','door','supply','beam','ladder','fence']);
const special=new Set(['lettering','sprite','symbol','scene','weapon','remains','animal','decal','aircraft']);
const manual=/(?:^|[_-])by[_-]|copyright|watermark|swast|font|logo|credits|banner|nazi|blood|naked|sex|porn|gore|deadbody|hentai|nude|corpse|bodypart|penis|zombie|(?:^|_)gib_|mario|kirby|sonic|pokemon/i;
const hash=(s:string)=>createHash('sha256').update(s).digest('hex').slice(0,20);
const home='data/generator',cache=home+'/visual-cache';
const key=(name:string)=>name.toLowerCase();
type Point={x:number;y:number};
const gap=SOLDIER_COLLISION.width;
function near(p:Point,a:Point,b:Point){
  const u=b.x-a.x,v=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*u+(p.y-a.y)*v)/(u*u+v*v||1)));
  return (p.x-a.x-t*u)**2+(p.y-a.y-t*v)**2<gap*gap;
}
function adjacent(a:PmsPolygon,b:PmsPolygon){
  for(let i=0;i<3;i++)for(let j=0;j<3;j++){
    const p=a.vertices[i],q=a.vertices[(i+1)%3],u=b.vertices[j],v=b.vertices[(j+1)%3];
    if(near(p,u,v)||near(u,p,q)||segmentsIntersect(p.x,p.y,q.x,q.y,u.x,u.y,v.x,v.y))return true;
  }
  return false;
}

/** Grid broad phase followed by triangle edge distances, including narrow seams. */
export function structures(polys:PmsPolygon[]){
  const buckets=new Map<number,number[]>(),parent=polys.map((_,i)=>i);
  function root(i:number){while(i!==parent[i]){parent[i]=parent[parent[i]];i=parent[i];}return i;}
  const valid:number[]=[];
  for(const [i,p] of polys.entries()){
    if(!SOLDIER_COLLIDABLE_TYPES.has(p.polyType))continue;
    const x=p.vertices.map(v=>v.x),y=p.vertices.map(v=>v.y);
    const l=Math.floor((Math.min(...x)-gap)/96),r=Math.floor(Math.max(...x)/96);
    const t=Math.floor((Math.min(...y)-gap)/96),b=Math.floor(Math.max(...y)/96);
    if(![l,r,t,b].every(v=>Number.isFinite(v)&&Math.abs(v)<3000)||(r-l+1)*(b-t+1)>5000)continue;
    valid.push(i);
    const seen=new Set<number>();
    for(let row=t;row<=b;row++)for(let col=l;col<=r;col++){
      const bin=row*8192+col;
      let ids=buckets.get(bin);
      if(!ids){ids=[];buckets.set(bin,ids);}
      for(const j of ids){
        if(seen.has(j)||root(i)===root(j))continue;
        seen.add(j);
        if(adjacent(p,polys[j]))parent[root(i)]=root(j);
      }
      ids.push(i);
    }
  }
  const groups=new Map<number,PmsPolygon[]>();
  for(const i of valid){
    const id=root(i);
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id)!.push(polys[i]);
  }
  return [...groups.values()];
}

/** Canonicalize horizontal reflection, triangle winding and storage order.
 * A coarser quantization also groups slightly moved copies. */
export function signature(bundle:BuildingPrefab['bundle'],grid=4){
  const q=(n:number)=>Math.sign(n)*Math.round(Math.abs(n)/grid);
  function direction(sign:number){
    const points=bundle.polygons.map(p=>[p.polyType,p.vertices.map(v=>[sign*q(v.x),q(v.y)]).sort()]).sort();
    const props=bundle.props.map(p=>{
      const c=computePropCorners(p.x,p.y,p.width,p.height,p.scaleX,p.scaleY,p.rotation);
      return [key(p.sceneryName),p.level,Array.from({length:4},(_,i)=>[sign*q(c[i*2]),q(c[i*2+1])]).sort()];
    }).sort();
    return JSON.stringify([points,props]);
  }
  return hash([direction(1),direction(-1)].sort()[0]);
}
type Tags={label:string;blocked:boolean};
export function extractBuildings(map:PmsMapData,source:string,tags:Map<string,Tags>,stock:Set<string>){
  const props=map.props.flatMap(p=>{
    const sc=map.scenery[p.style-1],name=sc&&key(sc.filename),tag=tags.get(name);
    if(!p.active||!p.alpha||!tag||tag.blocked||special.has(tag.label)||manual.test(name)||/[\\/:]/.test(name))return [];
    const box=computePropAabb(p);
    if(!(box.width>=2&&box.height>=2&&box.width<=1600&&box.height<=900))return [];
    return [{p,sc,box,label:tag.label}];
  });
  const result:BuildingPrefab[]=[];
  if(!props.some(row=>building.has(row.label)))return result;
  for(const group of structures(map.polygons)){
    if(group.length<3||group.length>160)continue;
    const vertices=group.flatMap(p=>p.vertices);
    const x=vertices.map(v=>v.x),y=vertices.map(v=>v.y);
    const l=Math.min(...x),r=Math.max(...x),t=Math.min(...y),b=Math.max(...y);
    const width=r-l,height=b-t,c=(l+r)/2;
    if(width<100||width>1500||height<50||height>750||width>height*8||height>width*3)continue;
    const attached=props.filter(({box})=>box.right>=l-10&&box.left<=r+10&&box.bottom>=t-10&&box.top<=b+10&&
      box.width<width*1.6&&box.height<height*2&&box.left>=l-width*.4&&box.right<=r+width*.4);
    if(!attached.length||attached.length>60||!attached.some(a=>building.has(a.label)))continue;
    // A mountainside with one crate is not a bunker. Look for lintels
    // and uprights, then favour structures with usable open space inside.
    let vertical=0,horizontal=0,area=0;
    for(const {vertices:v} of group){
      for(let i=0;i<3;i++){
        const dx=Math.abs(v[i].x-v[(i+1)%3].x),dy=Math.abs(v[i].y-v[(i+1)%3].y);
        if(dx<2&&dy>22)vertical+=dy;
        if(dy<2&&dx>36)horizontal+=dx;
      }
      area+=Math.abs((v[1].x-v[0].x)*(v[2].y-v[0].y)-(v[1].y-v[0].y)*(v[2].x-v[0].x))/2;
    }
    if(vertical<height*1.35||horizontal<width*1.1||area>width*height*.8||area<width*height*.045||
      !attached.some(a=>['base','wall','door','beam','ladder'].includes(a.label))||group.length>60)continue;
    // Measure the usable room inside the outline. A roof and floor in the
    // same column or a sheltered entrance count. A lone wall does not.
    const cuts=Array.from({length:15},(_,i)=>surfacesAt(group,l+width*(i+.5)/15));
    const rooms=cuts.filter(column=>column.some((solid,j)=>j>0&&solid.top-column[j-1].bottom>=30)).length;
    const support=(column:typeof cuts[number])=>column.some(s=>s.bottom-s.top>=.48*height);
    const bothSides=cuts.slice(0,5).some(support)&&cuts.slice(-5).some(support);
    const roofs=cuts.filter(column=>column.some(s=>s.top<t+height*.35&&s.bottom<b-32)).length;
    const architecture=attached.filter(a=>['base','wall','door'].includes(a.label)).length;
    if(roofs<4||width<height*.55||height<56||width>height*6)continue;
    if(rooms<4&&!(bothSides&&roofs>=5)&&!(architecture>=2&&roofs>=6))continue;
    if(!architecture&&rooms<6&&!bothSides)continue;
    if(attached.filter(a=>building.has(a.label)).length<2&&rooms<6)continue;
    const round=(n:number)=>Math.round(n*100)/100;
    const bundle:BuildingPrefab['bundle']={spawns:[],colliders:[],waypoints:[],
      polygons:group.map(p=>({polyType:p.polyType,bounciness:p.bounciness,
        vertices:p.vertices.map(({x,y,color,u,v})=>({x:round(x-c),y:round(y-b),color,u:Math.round(u*1e6)/1e6,v:Math.round(v*1e6)/1e6}))})),
      props:attached.map(({p,sc})=>({sceneryName:sc.filename,sceneryDate:sc.date,width:p.width,height:p.height,
        x:p.x-c,y:p.y-b,rotation:p.rotation,scaleX:p.scaleX,scaleY:p.scaleY,alpha:p.alpha,color:p.color,level:p.level}))};
    const labels=attached.map(a=>a.label);
    const required=[...new Set(bundle.props.map(p=>p.sceneryName).filter(name=>!stock.has(key(name))))];
    const id='building-'+signature(bundle);
    result.push({id,name:source+' · '+labels.find(s=>building.has(s)),source,popularity:1,labels,required,
      bounds:{left:-width/2,right:width/2,top:-height,bottom:0,width,height},createdAt:0,updatedAt:0,bundle});
  }
  return result;
}

export async function sheet(items:BuildingPrefab[],out:string,page?:number){
  const assets=JSON.parse(fs.readFileSync(cache+'/assets.json','utf8')) as {kind:string;name:string;width:number;height:number}[];
  const table=new Map(assets.map((a,i)=>[a.kind==='scenery'?key(a.name):'',i]));
  const fd=fs.openSync(cache+'/images.bin','r');
  const icons=new Map<string,string>();
  const w=page===undefined?208:150,h=page===undefined?132:94;
  let svg='<svg width="'+w*8+'" height="'+h*8+'" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#141a20"/>';
  try{
    const subset=page===undefined?items.slice().sort((a,b)=>hash('sheet'+a.id).localeCompare(hash('sheet'+b.id))).slice(0,64)
      :items.slice(page*64,page*64+64);
    for(const [n,item] of subset.entries()){
      const scale=Math.min((w-20)/item.bounds.width,(h-32)/item.bounds.height);
      svg+='<svg x="'+n%8*w+'" y="'+Math.floor(n/8)*h+'" width="'+w+'" height="'+h+'"><g transform="translate('+w/2+' '+(h-14)+') scale('+scale+')">';
      for(let layer=0;layer<=2;layer++){
        if(layer===1)for(const poly of item.bundle.polygons){
          const {r,g,b}=poly.vertices[0].color;
          svg+='<polygon points="'+poly.vertices.map(v=>v.x+','+v.y).join(' ')+'" fill="rgb('+[r,g,b].join(',')+')" stroke="#96a6a4" stroke-width=".6"/>';
        }
        for(const p of item.bundle.props){
          if(p.level!==layer)continue;
          const name=key(p.sceneryName),idx=table.get(name);
          if(idx===undefined)continue;
          if(!icons.has(name)){
            const raw=Buffer.alloc(64*64*4);
            fs.readSync(fd,raw,0,raw.length,idx*raw.length);
            const a=assets[idx],k=64/Math.max(a.width,a.height),width=Math.max(1,Math.round(a.width*k)),height=Math.max(1,Math.round(a.height*k));
            const png=await sharp(raw,{raw:{width:64,height:64,channels:4}}).extract({width,height,left:Math.floor((64-width)/2),top:Math.floor((64-height)/2)}).png().toBuffer();
            icons.set(name,png.toString('base64'));
          }
          svg+='<image href="data:image/png;base64,'+icons.get(name)+'" width="'+p.width+'" height="'+p.height+'" preserveAspectRatio="none" opacity="'+p.alpha/255+'" transform="translate('+p.x+' '+p.y+') rotate('+(-p.rotation*180/Math.PI)+') scale('+p.scaleX+' '+p.scaleY+')"/>';
        }
      }
      svg+='</g><rect x="1" y="1" width="'+(w-2)+'" height="'+(h-2)+'" fill="none" stroke="#394450"/>';
      if(page!==undefined)svg+='<text x="4" y="12" font-size="12" fill="white">'+(page*64+n+1)+'</text>';
      svg+='</svg>';
    }
  }finally{fs.closeSync(fd);}
  await sharp(Buffer.from(svg+'</svg>')).png().toFile(path.join(out,page===undefined?'buildings.png':'review-'+page+'.png'));
}

async function main(){
  const out=process.argv[2]&&path.resolve(process.argv[2]);
  if(!out||out===path.resolve(home))throw Error('Use mine-prefabs.ts WORKSPACE with measured training-run/samples.jsonl');
  const families=new Map<string,number>(),held=new Set<string>();
  for await(const line of createInterface({input:fs.createReadStream(path.join(out,'training-run/samples.jsonl'))})){
    const row=JSON.parse(line);
    if(row.holdout)held.add(row.key);
    else if(Number.isSafeInteger(row.family))families.set(row.key,row.family);
  }
  if(!families.size)throw Error('Missing family identifiers. Run measure first.');
  const config=normalizeConfig(JSON.parse(fs.readFileSync('data/config.json','utf8').replace(/^\uFEFF/,'')));
  const dir=path.join(out,'cache');
  const scanner=new SoldatMapScanner(config.soldatPath,config.extraSources,config.customRules,dir,path.join(dir,'thumbnails'),config.builtinPrefixOverrides);
  await scanner.scanAsync(true);
  const {excluded}=trainingLibrary(path.resolve(home),scanner.getAllEntries());
  const tags=new Map<string,Tags>(),stock=new Set<string>();
  for(const [name,,label,,,,blocked] of JSON.parse(fs.readFileSync(cache+'/semantic-labels.json','utf8')))
    tags.set(key(name),{label,blocked});
  const hints=home+'/scenery-descriptions/descriptions.jsonl';
  if(fs.existsSync(hints))for await(const line of createInterface({input:fs.createReadStream(hints)})){
    const hint=JSON.parse(line),tag=tags.get(key(hint.key).slice(8));
    if(tag&&hint.unsuitable)tag.blocked=true;
  }
  for(const file of fs.readFileSync(path.join(config.soldatPath,'readonly.txt'),'utf8').split(/\r?\n/)){
    const name=key(file.trim()).replaceAll('\\','/');
    if(name.startsWith('scenery-gfx/'))stock.add(name.slice(12));
  }
  const clusters=new Map<string,{item:BuildingPrefab;families:Set<number>}>();
  const seen=new Set<string>();
  let total=0;
  for(const e of scanner.getAllEntries()){
    const k=auditKey(e),family=families.get(k);
    if(family===undefined||held.has(k)||seen.has(k)||excluded(e))continue;
    seen.add(k);
    const bytes=fs.readFileSync(e.fullPath),map=parsePmsFull(bytes);
    if(map.crc32!==e.crc32||bytes.length!==e.fileSize||map.parseWarnings.length)continue;
    for(const item of extractBuildings(map,e.baseName,tags,stock)){
      const id=signature(item.bundle,16);
      const group=clusters.get(id)??{item,families:new Set<number>()};
      group.families.add(family);
      if(item.required.length<group.item.required.length)group.item=item;
      clusters.set(id,group);
      total++;
    }
    if(seen.size%2000===0)console.log('Scanned',seen.size,'maps,',clusters.size,'clusters');
  }
  const candidates=[...clusters.values()].map(({item,families})=>({...item,popularity:families.size}));
  const score=(p:BuildingPrefab)=>Math.min(2,p.popularity/3)+2*Number(!p.required.length)+
    Math.min(5,p.labels.filter(x=>building.has(x)).length)+Math.min(2,p.bundle.polygons.length/5)+
    3*Number(p.labels.some(x=>x==='wall'||x==='door'||x==='base'))+Number(p.source.endsWith('_f'))-
    .12*p.bundle.polygons.length-.05*p.bundle.props.length;
  candidates.sort((a,b)=>score(b)-score(a)||a.id.localeCompare(b.id));
  const result:BuildingLibrary={version:1,items:[]};
  const exclusions=path.join(out,'rejected-buildings.json');
  const rejected=new Set<string>(fs.existsSync(exclusions)?JSON.parse(fs.readFileSync(exclusions,'utf8')):[]);
  const pending:BuildingPrefab[]=[];
  const ids=new Set<string>(),hulls=new Set<string>();
  let size=64;
  for(const item of candidates){
    if(rejected.has(item.id))continue;
    const bytes=Buffer.byteLength(JSON.stringify(item))+1;
    const hull=signature({...item.bundle,props:[]},12);
    if(ids.has(item.id)||hulls.has(hull))continue;
    hulls.add(hull);
    if(size+bytes>4*1024*1024){pending.push(item);continue;}
    size+=bytes;
    ids.add(item.id);
    result.items.push(item);
    if(result.items.length>=500)break;
  }
  fs.writeFileSync(path.join(out,'prefabs.json'),JSON.stringify(result));
  console.log('Buildings',total,'clusters',clusters.size,'published in workspace',result.items.length,'bytes',size);
  await sheet(result.items,out);
  if(process.argv.includes('--review')){
    const all=[...result.items,...pending];
    fs.writeFileSync(path.join(out,'review.json'),JSON.stringify(all));
    for(let i=0;i<all.length/64;i++)await sheet(all,out,i);
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
