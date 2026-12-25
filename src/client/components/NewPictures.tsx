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
    {tp(count, '{n} new scenery picture has no description yet, so the editor finds it by file name only.', '{n} new scenery pictures have no description yet, so the editor finds them by file name only.')}{' '}
    {tr('Train visual AI first, then run {command} in the folder of the program. It makes sheets for an AI that describes pictures; {check} takes over what it wrote.', {
      command: <code className="select-all">npx tsx scripts/ai/scenery-sheets.ts make --append</code>, check: <code className="select-all">npx tsx scripts/ai/scenery-sheets.ts check</code> })}
  </p>;
}
