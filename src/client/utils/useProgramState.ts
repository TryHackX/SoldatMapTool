import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProgramState } from '@shared/apiTypes';
import { jobRequest } from './jobRequest';

export const fetchProgramState = () => jobRequest<ProgramState>('/api/system/state');

/** What the program says about itself: something wrong, a new version. Looked up on focus and once a minute. */
export function useProgramState() {
  const [state, setState] = useState<ProgramState>();
  const first = useRef<ProgramState>(undefined);
  const look = useCallback(() => fetchProgramState().then((next) => {
    if (!next.started) return;
    first.current ??= next;
    setState((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
  }, () => { /* A server that starts again answers the next look. */ }), []);
  useEffect(() => {
    void look();
    const onFocus = () => { if (!document.hidden) void look(); };
    const timer = window.setInterval(onFocus, 60_000);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [look]);
  /** The server runs the new version already, but this page is of before */
  const oldPage = !!state && !state.newer && state.built !== first.current?.built;
  return { state, oldPage, look };
}
