/** One program of the export: it reads maps, one after another, and writes their rasters into a file of its own. */
import fs from 'node:fs';
import { exportMap, type ExportJob } from './export-map';

type Settings=Parameters<typeof exportMap>;
export interface ExportStart { file:string; shard:number; opacity:Settings[1]; boxes:NonNullable<Settings[3]>; barred:string[] }

let start:ExportStart,barred:Set<string>,fd=-1,offset=0;
process.on('message',(message:{start:ExportStart}|{job:ExportJob}|null)=>{
  if(message===null){fs.closeSync(fd);process.disconnect();return;}
  if('start' in message){start=message.start;barred=new Set(start.barred);fd=fs.openSync(start.file,'w');return;}
  const {job}=message,result=exportMap(job,start.opacity,barred,start.boxes);
  if('skipped' in result){process.send!({name:job.name,skipped:result.skipped});return;}
  fs.writeSync(fd,result.blob);
  process.send!({record:{...result.record,shard:start.shard,offset,length:result.blob.length}});
  offset+=result.blob.length;
});
