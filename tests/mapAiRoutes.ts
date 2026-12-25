/** The routes of the Map AI on a temporary folder, with a Node script in place of the Python worker. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { mapAiRouter, type MapAiParts } from '../src/server/mapAi';
import { KeptDrawings } from '../src/server/keptDrawings';
import { MODEL_FILES } from '../scripts/ai/mapgen/publish';
import type { SoldatMapScanner } from '../src/server/soldatScanner';
import { createEmptyMap } from '../src/shared/emptyMap';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { DRAWN_PLANE_COUNT } from '../src/shared/mapgen/datasetPlanes';
import { PLANE, rasteriseMap } from '../src/shared/mapgen/raster';

export const folder=()=>fs.mkdtempSync(path.join(os.tmpdir(),'sms-map-ai-'));
/** The routes of the Map AI on a temporary folder. `worker` is the script that stands in for the Python process. */
export async function withRouter(worker:string,work:(base:string,started:()=>number,dir:string)=>Promise<void>,scanner:Partial<SoldatMapScanner>={},
  parts:(dir:string)=>MapAiParts=()=>({})) {
  const dir=folder(),models=path.join(dir,'mapgen'),stub=path.join(dir,'worker.cjs');
  fs.mkdirSync(models);
  const made=parts(dir);
  for(const name of MODEL_FILES)fs.writeFileSync(path.join(models,name),'x');
  fs.writeFileSync(path.join(models,'model.json'),JSON.stringify({version:1,created:'x',modes:{}}));
  fs.writeFileSync(stub,worker);
  const real=childProcess.spawn,children:childProcess.ChildProcess[]=[];
  childProcess.spawn=(()=>{const child=real(process.execPath,[stub],{windowsHide:true});children.push(child);return child;}) as unknown as typeof real;
  syncBuiltinESMExports();
  const server=express().use('/ai',mapAiRouter(dir,scanner as SoldatMapScanner,path.join(dir,'runtime'),new KeptDrawings(path.join(dir,'last-drawings')),
    {look:async ({detail})=>({check:{detail,points:0},waypoints:[]}),...made})).listen(0,'127.0.0.1');
  try {
    await new Promise(done=>server.once('listening',done));
    await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}/ai`,()=>children.length,dir);
  } finally {
    await made.gallery?.end();
    childProcess.spawn=real;
    syncBuiltinESMExports();
    for(const child of children)if(child.exitCode===null&&child.signalCode===null){const gone=new Promise(done=>child.once('exit',done));child.kill();await gone;}
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
}
export const until=async (true_:()=>boolean|Promise<boolean>)=>{for(let i=0;i<2000&&!await true_();i++)await new Promise(done=>setTimeout(done,10));};

/** Hands out the drawing of `drawingIn` for every variant and writes down what it was asked for. */
export const DRAWS="const fs=require('fs'),path=require('path');console.log(JSON.stringify({ready:true,device:'card'}));"+
  "require('readline').createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);if(r.cmd==='quit')process.exit(0);"+
  "fs.writeFileSync(path.join(__dirname,'asked.json'),line);const maps=[];"+
  "for(let k=0;k<r.count;k++){const planes=path.join(r.out,r.id+'-'+k+'.planes');fs.copyFileSync(path.join(__dirname,'drawn.bin'),planes);"+
  "maps.push({...JSON.parse(fs.readFileSync(path.join(__dirname,'drawn.json'))),planes,seed:r.seed+k,index:k,nearest:.2,layout:r.layout?.[k]?.name});}"+
  "console.log(JSON.stringify({id:r.id,maps}));});";
/** A hill with a rolling outline and shading, and two pictures over it. */
export function drawingIn(dir:string) {
  const line=Array.from({length:101},(_,i)=>({x:8*i,y:100+30*Math.sin(i/12)}));
  const ground=line.slice(1).flatMap((p,i)=>[[line[i],p,{x:p.x,y:300}],[line[i],{x:p.x,y:300},{x:line[i].x,y:300}]] as const)
    .map(corners=>createPolygonFromPoints([...corners],{polyType:0}));
  const frame={left:-32,top:0,width:216,height:88},n=frame.width*frame.height,planes=new Uint8Array(DRAWN_PLANE_COUNT*n);
  planes.set(rasteriseMap({...createEmptyMap(),polygons:ground},frame,128)!.planes);
  for(let i=0;i<n;i++)if(planes[i])for(const plane of [PLANE.red,PLANE.green,PLANE.blue])planes[plane*n+i]=120+Math.round(20*Math.sin(i%frame.width/4)*Math.sin(i/frame.width/4));
  fs.writeFileSync(path.join(dir,'drawn.bin'),planes);
  const prop=(file:string,x:number)=>({file,x,y:40,rotation:0,scaleX:1,scaleY:1,alpha:255,colour:[255,255,255],level:0,support:2});
  fs.writeFileSync(path.join(dir,'drawn.json'),JSON.stringify({...frame,spawns:[[1,100,60]],props:[prop('sign.bmp',100),prop('tree.png',300)],colliders:[],
    globals:{texture:'sand.bmp',uvScaleX:128,uvScaleY:128,skyTop:[9,9,9],skyBottom:[9,9,9],weather:1,steps:1,jet:77,grenades:1,medikits:1}}));
}
export const post=(url:string,body?:unknown)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body??{})});
export const withPictures=(dir:string)=>({getResolver:()=>({findBestRenderFile:(_:string,name:string)=>({fullPath:path.join(dir,'picture.png'),diskName:name})})}) as unknown as Partial<SoldatMapScanner>;
