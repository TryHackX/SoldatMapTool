import { useEffect, useState } from 'react';
import { tp, tr } from '../i18n';
import { jobRequest, sentenceOf } from '../utils/jobRequest';

/** Says how many scenery pictures came after the last descriptions, and how they get theirs. */
export function NewPictures() {
  const [count, setCount] = useState(0);
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    let shown = true;
    jobRequest<{ count: number }>('/api/editor/scenery-contents/new').then(
      answer => { if (shown) setCount(answer.count); }, error => { if (shown) setProblem(sentenceOf(error)); });
    return () => { shown = false; };
  }, []);
  if (problem) return <p role="alert" className="break-words text-amber-200">{problem}</p>;
  if (!count) return null;
  return <p className="text-amber-200">
    {tp(count, 'new_scenery_pictures_have_no_description')}{' '}
    {tr('train_visual_ai_first_then_run_command', {
      command: <code className="select-all">npx tsx scripts/ai/scenery-sheets.ts make --append</code>, check: <code className="select-all">npx tsx scripts/ai/scenery-sheets.ts check</code> })}
  </p>;
}
