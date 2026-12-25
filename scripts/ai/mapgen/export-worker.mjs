import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { tsImport } from 'tsx/esm/api';

const {exportMap}=await tsImport('./export-map.ts',import.meta.url);
const fd=fs.openSync(workerData.file,'w');
const barred=new Set(workerData.barred??[]);
let offset=0;
parentPort.on('message',job=>{
  if(job===null){fs.closeSync(fd);parentPort.postMessage(null);parentPort.close();return;}
  const result=exportMap(job,workerData.opacity,barred,workerData.boxes??{});
  if('skipped' in result){parentPort.postMessage({name:job.name,skipped:result.skipped});return;}
  fs.writeSync(fd,result.blob);
  parentPort.postMessage({record:{...result.record,shard:workerData.shard,offset,length:result.blob.length}});
  offset+=result.blob.length;
});
