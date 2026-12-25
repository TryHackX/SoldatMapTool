import type { VisualItem,VisualModel } from '@shared/visualModel';

export function updateSceneryReview(model:VisualModel,revision:number,item:VisualItem,affected:VisualItem[]=[]){
  if((model.reviewRevision??0)>revision)return model;
  const changed=new Map([...affected,item].map(a=>[a.name,a]));
  const replace=(a:VisualItem)=>a.roles?(changed.get(a.name)??a):a;
  return {...model,reviewRevision:revision,items:model.items.map(replace),extra:model.extra?.map(replace)};
}
