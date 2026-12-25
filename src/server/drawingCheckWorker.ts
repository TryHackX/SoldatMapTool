/** Looks a drawing over in a program of its own (drawingCheck.ts): can every flag be reached, and paths for bots. */
import './programEnd';
import { assembleMap } from '../shared/mapgen/assemble';
import { mapAiFineness } from '../shared/mapgen/api';
import { checkDrawing } from '../shared/mapgen/checkDrawing';
import type { CheckJob } from './drawingCheck';
import { KeptDrawings } from './keptDrawings';

// The server ended, or gave this one up.
process.once('disconnect',()=>process.exit());
process.once('message',({folder,id,detail}:CheckJob)=>{
  const drawings=new KeptDrawings(folder,null);
  // It may have been dropped meanwhile.
  if(!drawings.has(id))process.exit();
  const {drawing,drawn}=drawings.open(id);
  // The ground and the starts are the same without the scenery.
  const {map}=assembleMap({...drawn,props:[]},{...mapAiFineness(detail),pictureSize:()=>undefined});
  process.send!(checkDrawing(map,drawing.request.mode,detail),()=>process.disconnect());
});
