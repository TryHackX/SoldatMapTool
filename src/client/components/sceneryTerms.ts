import type { SceneryLabel } from '@shared/sceneryReview';
import { t } from '../i18n';

const content:Record<SceneryLabel,string>={
  tree:'Trees',canopy:'Treetops',bush:'Shrubs',grass:'Grass',vine:'Hanging plants',rock:'Rocks',
  base:'Fortifications',supply:'Supplies',fence:'Fences',landmark:'Buildings and landmarks',
  beam:'Beams and pipes',wall:'Walls',bridge:'Bridges',ladder:'Ladders',light:'Lamps',
  cloud:'Clouds',sun:'Sun',moon:'Moon',glow:'Light effects',shadow:'Shadows',landscape:'Landscapes',
  water:'Water',surface:'Surfaces',sign:'Signs',lettering:'Lettering',sprite:'Characters',
  symbol:'Symbols',weapon:'Weapons and effects',mask:'Masks',scene:'Pictures',
  vehicle:'Vehicles',aircraft:'Planes and helicopters',furniture:'Furniture',machine:'Machines',
  cable:'Ropes and cables',decal:'Surface marks',remains:'Remains',animal:'Animals',door:'Doors and windows',
};
export function sceneryLabel(key?:string){
  return key&&Object.hasOwn(content,key)?t(content[key as SceneryLabel]):t('Unknown content');
}
