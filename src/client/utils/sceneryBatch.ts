import type { VisualItem, VisualModel } from '@shared/visualModel';

const key='sms.skippedScenery';
let memory:{created?:string;ids:string[]}|undefined;

// Skipping is a browsing choice, never a training label. Keep it per tab
// until the catalogue is retrained. The queue stays usable without storage.
export function skippedArtwork(){
  if(!memory){
    memory={ids:[]};
    try {
      const current=JSON.parse(sessionStorage.getItem(key)??'null');
      if(typeof current?.created==='string'&&Array.isArray(current.ids)){
        memory.created=current.created;
        memory.ids=current.ids.filter((id:unknown)=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id)).slice(-30000);
      }
    }catch{ /* Private session */ }
  }
  return memory;
}
function skipped(model:VisualModel){
  const current=skippedArtwork(),created=model.report.created;
  return current.created===created?current:(memory={created,ids:[]});
}
export function skipScenery(model:VisualModel,item:VisualItem){
  const s=item.suggestion;
  if(!s)return;
  const state=skipped(model);
  if(!state.ids.includes(s.id))state.ids.push(s.id);
  try{sessionStorage.setItem(key,JSON.stringify(state));}catch{ /* Keep the in-memory skips */ }
}
