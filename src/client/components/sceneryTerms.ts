import type { SceneryLabel } from '@shared/sceneryReview';
import { t, type TextKey } from '../i18n';

const content:Record<SceneryLabel,TextKey>={
  tree:'trees',canopy:'treetops',bush:'shrubs',grass:'grass',vine:'hanging_plants',rock:'rocks',
  base:'fortifications',supply:'supplies',fence:'fences',landmark:'buildings_and_landmarks',
  beam:'beams_and_pipes',wall:'walls',bridge:'bridges',ladder:'ladders',light:'lamps',
  cloud:'clouds',sun:'sun',moon:'moon',glow:'light_effects',shadow:'shadows',landscape:'landscapes',
  water:'water',surface:'surfaces',sign:'signs',lettering:'lettering',sprite:'characters',
  symbol:'symbols',weapon:'weapons_and_effects',mask:'masks',scene:'pictures',
  vehicle:'vehicles',aircraft:'planes_and_helicopters',furniture:'furniture',machine:'machines',
  cable:'ropes_and_cables',decal:'surface_marks',remains:'remains',animal:'animals',door:'doors_and_windows',
};
export function sceneryLabel(key?:string){
  return key&&Object.hasOwn(content,key)?t(content[key as SceneryLabel]):t('unknown_content');
}
