import type { MapIndexEntry } from '../shared/apiTypes';
import type { CourseMode } from '../shared/courseGenerator';
import { hazardShare, inferredMode, loadable } from './climbCollections';

export function sampleMode(entry: MapIndexEntry): CourseMode | undefined {
  if (!loadable(entry) || entry.polygonCount < 12) return;
  const teams = entry.spawnTeamCounts;
  // The library puts unprefixed files in its DM browser group. This convention
  // is not a training label. Also examine unrecognised author prefixes.
  if (entry.prefix==='__none__'||entry.modeGroupId==='other') {
    const hazards=hazardShare(entry);
    const lowFuel=entry.startJetGame<=20;
    const jumping=/climb|jumptest|kreedz/i.test(entry.baseName);
    if (teams[1] && teams[6] && lowFuel &&
      (hazards>=0.15 || (jumping && hazards>=0.04) || (!teams[2]&&hazards>=0.08))) return 'climb';
    if (teams[0]>=2 && !teams[5] && !teams[6] && !jumping && (!lowFuel||hazards<0.08))return 'symmetric';
    return;
  }
  const mode = entry.modeGroupId === 'dm' ? 'dm' : inferredMode(entry);
  if (mode === 'climb' && teams[1] && teams[6]) return 'climb';
  if (mode === 'dm' && teams[0] && !teams[5] && !teams[6]) return 'symmetric';
  if (teams[1] && teams[2] && teams[5] && teams[6]) {
    if (mode === 'tw') return 'trenchwars';
    if (mode === 'ctf') return 'ctf';
  }
}
