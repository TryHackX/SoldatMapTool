import assert from 'node:assert/strict';
import test from 'node:test';
import { rankEditorChoices, trainEditorChoices, type ChoicePoint } from '../src/shared/editorChoices';

const base={terrain:'terrain:1:101',mode:'ctf',texture:'default.bmp'};
const before:ChoicePoint={file:'grass.png',level:0,x:.3,y:.25,width:48,height:28,angle:0,flip:false};
const after:ChoicePoint={...before,file:'FERN.PNG',x:before.x+.001,angle:before.angle+.18,
  flip:!before.flip,width:before.width*.8,height:before.height*1.1};
test('editor suggestions pool independent maps with a local preference and do not count pasted rows as new evidence',()=>{
  const rows=[{...base,before,after},{...base,after:{...before,file:'sapling.png'}}];
  const model=trainEditorChoices(rows);
  const local=rankEditorChoices(model,'ctf',base.texture,before);
  assert.ok(local.get('fern.png')!>local.get('sapling.png')!);
  assert.ok(local.get('grass.png')!<0);
  assert.equal(rankEditorChoices(model,'climb',base.texture,before).size,0);
  assert.equal(rankEditorChoices(model,'ctf',base.texture,{...before,y:before.y+.8}).size,0);
  assert.deepEqual(trainEditorChoices([...rows,...rows]).prototypes,model.prototypes);
  const more=trainEditorChoices([...rows,{...rows[0],terrain:'other'}]);
  assert.ok(rankEditorChoices(more,'ctf',base.texture,before).get('fern.png')!>local.get('fern.png')!);
});

test('turning, stretching or tinting a picture counts as one more vote for it, whatever the values are',()=>{
  const rank=(after:ChoicePoint)=>rankEditorChoices(trainEditorChoices([{...base,before,after}]),'ctf',base.texture,before);
  assert.deepEqual(rank({...before,angle:1.2,width:90,height:12,flip:true,rgba:[255,0,0,90]}),rank({...before,x:before.x+.05}));
});
