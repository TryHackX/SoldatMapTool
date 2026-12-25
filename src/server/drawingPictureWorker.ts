/** Puts one drawing of the Map AI together and draws a small picture of the map (drawingPicture.ts). */
import sharp from 'sharp';
import { ArtLibrary, assembleDrawing, renderMapImage } from '../../scripts/ai/mapgen/render-map';
import type { SoldatAssetResolver } from './assetResolver';
import type { PictureAnswer, PictureJob } from './drawingPicture';

/** The shape of the pictures on the sheet, and how much finer they are drawn than kept. */
const WIDTH=480,HEIGHT=288,FINER=2;

process.once('message',async ({drawn,detail,barred,light,files}:PictureJob)=>{
  const art=new ArtLibrary({findBestRenderFile:(category:string,name:string)=>files[(category+'/'+name).toLowerCase()]??null} as unknown as SoldatAssetResolver);
  const {map,report}=assembleDrawing(drawn,art,new Set(barred),detail,light&&{least:light.least,texture:name=>light.textures[name.toLowerCase()]});
  const answer:PictureAnswer={polygons:report.polygons};
  if(report.polygons){
    // The whole map in the middle of the picture, whatever its shape.
    const {left,top,width,height}=map.polyBounds,scale=Math.max(width*1.06/WIDTH,height*1.06/HEIGHT,1e-3);
    const x=left+width/2,y=top+height/2,w=WIDTH*scale/2,h=HEIGHT*scale/2;
    const image=await renderMapImage(map,art,{width:WIDTH*FINER,crop:[x-w,y-h,x+w,y+h]});
    answer.jpeg=(await sharp(image.pixels,{raw:{width:image.width,height:image.height,channels:4}}).resize(WIDTH,HEIGHT,{fit:'fill'}).jpeg({quality:82}).toBuffer()).toString('base64');
  }
  process.send!(answer,()=>process.disconnect());
});
