import type { MapCompactEntry } from '@shared/apiTypes';
import { WALL_PLAN_VERSION, type WallSettings } from '@shared/wallProtection';
import { t } from '../i18n';
import { postJob } from './jobRequest';

type Entry=Pick<MapCompactEntry,'id'|'baseName'|'crc32'>;
type Result={added:number;folder?:string;filename?:string};
const route='/api/workshop/wall-protection';

export async function wallExporter(run:string,maxLength:number) {
  const version=await fetch(route,{cache:'no-store'});
  if (!version.ok && version.status!==404) throw Error(version.statusText);
  // A page built while the program was running can meet a server that plans the walls differently
  if (!version.ok || (await version.json()).version!==WALL_PLAN_VERSION) throw Error(t('Start the program again, then save the copies again.'));
  return (entry:Entry,settings:WallSettings)=>
    postJob<Result>(route+'/'+encodeURIComponent(entry.id),{run,crc:entry.crc32,maxLength,settings});
}
