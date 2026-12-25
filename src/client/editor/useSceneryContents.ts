import { useEffect, useState } from 'react';
import type { SceneryContent } from '@shared/apiTypes';
import { jobRequest, sentenceOf } from '../utils/jobRequest';
import { t } from '../i18n';

const NONE: SceneryContent[] = [];

/** What the scenery pictures show, asked for when the list of pictures is first seen and again with every new list. */
export function useSceneryContents(seen: boolean, list: unknown): { contents: SceneryContent[]; ready: boolean; problem?: string } {
  const [state, setState] = useState<{ list: unknown; contents: SceneryContent[]; problem?: string }>();
  const due = seen && Boolean(list) && state?.list !== list;
  useEffect(() => {
    if (!due) return;
    let current = true;
    jobRequest<SceneryContent[]>('/api/editor/scenery-contents').then(
      contents => { if (current) setState({ list, contents: Array.isArray(contents) ? contents : NONE }); },
      error => { if (current) setState({ list, contents: NONE, problem: sentenceOf(error) ?? t('What the pictures show could not be read. The search finds them by file name only.') }); });
    return () => { current = false; };
  }, [due, list]);
  return { contents: state?.contents ?? NONE, ready: Boolean(state), problem: state?.problem };
}
