import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Columns2, FilePenLine, Loader2, RotateCcw } from 'lucide-react';
import type { EditorDraftSummary, EditorVersion, EditorVersionList } from '@shared/apiTypes';
import type { PmsMapData } from '@shared/pmsParser';
import { locale, t, tp } from '../../i18n';
import { jobRequest } from '../../utils/jobRequest';
import { reasonOf } from '../../utils/mapCache';
import { useDrawnPicture } from '../../utils/useMapThumbnail';
import { readDiscarded, readVersion } from '../keptMaps';

const VersionCompare = lazy(() => import('../../components/SelectedMapsCompare').then((m) => ({ default: m.VersionCompare })));

/** Day and minute, as the lists of earlier work say them */
export const momentOf = (time: number) => new Date(time).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const ACTION = 'flex items-center gap-1 rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-200 hover:bg-zinc-800 disabled:opacity-40';

function Row({ pictureKey, load, title, note, children }: { pictureKey: string; load: () => Promise<PmsMapData>; title: string; note: string; children: ReactNode }) {
  const picture = useDrawnPicture(pictureKey, load);
  return (
    <li className="flex gap-2 p-1.5">
      <div className="grid h-14 w-[92px] shrink-0 place-items-center overflow-hidden rounded bg-zinc-900 text-[10px] text-zinc-500">
        {picture ? <img src={picture} alt="" className="h-full w-full object-cover" /> : picture === null ? <Loader2 size={13} className="animate-spin" /> : t('No preview')}
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="truncate text-[11px] font-semibold text-zinc-200" title={title}>{title}</div>
        <div className="truncate text-[10px] text-zinc-400" title={note}>{note}</div>
        <div className="flex flex-wrap gap-1">{children}</div>
      </div>
    </li>
  );
}

/** The last saves of the open map, and what was thrown away in the last week. */
export function EarlierSaves({ query, saves, map, onOpen, onPutBack, onOpenDraft }: {
  /** Which files to list, see `versionsQuery` */
  query: string;
  /** Counts the saves: after each the list is read again */
  saves: number;
  /** The map in the editor, to compare with */
  map: PmsMapData;
  onOpen: (version: EditorVersion) => void;
  onPutBack: (version: EditorVersion) => void;
  onOpenDraft: (draft: EditorDraftSummary) => Promise<void>;
}) {
  const [list, setList] = useState<EditorVersionList>();
  const [problem, setProblem] = useState('');
  const [compared, setCompared] = useState<EditorVersion>();
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    jobRequest<EditorVersionList>('/api/editor/versions?' + query, { signal })
      .then((read) => { if (!signal.aborted) { setList(read); setProblem(''); } })
      .catch((err) => { if (!signal.aborted) setProblem(reasonOf(err)); });
    return () => controller.abort();
  }, [query, saves]);

  const polygons = (n: number) => tp(n, '{n} polygon', '{n} polygons', { n: n.toLocaleString(locale) });
  return (
    <section className="space-y-2" aria-label={t('Last saves')}>
      <div>
        <h3 className="text-[11px] font-semibold text-zinc-200">{t('Last saves')}</h3>
        <p className="text-[10px] text-zinc-500">{t('Every save keeps the map as it was before, the last ten times.')}</p>
      </div>
      {problem && <p role="alert" className="text-[11px] text-red-200">{problem}</p>}
      {list && !list.versions.length && <p className="text-[11px] text-zinc-400">{t('Nothing yet. The first one appears here after you save over a map.')}</p>}
      {!!list?.versions.length && (
        <ul className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800 bg-zinc-950/80">
          {list.versions.map((version) => (
            <Row key={version.id} pictureKey={version.id} load={() => readVersion(version, map)} title={momentOf(version.savedAt)}
              note={[!version.own && version.name, polygons(version.polygonCount), version.present && t('in the file at the moment')].filter(Boolean).join(' · ')}>
              <button type="button" className={ACTION} onClick={() => setCompared(version)} title={t('Shows this save beside the map in the editor')}><Columns2 size={11} />{t('Compare')}</button>
              <button type="button" className={ACTION} onClick={() => onOpen(version)} title={t('Opens this save as unsaved work. The file stays as it is.')}><FilePenLine size={11} />{t('Open')}</button>
              {!version.present && <button type="button" className={ACTION} onClick={() => onPutBack(version)}
                title={t('Writes this save into the file {name}.pms. The state it has at the moment goes to this list.', { name: version.name })}><RotateCcw size={11} />{t('Put back')}</button>}
            </Row>
          ))}
        </ul>
      )}
      {!!list?.discarded.length && <>
        <h3 className="text-[11px] font-semibold text-zinc-200">{t('Discarded in the last week')}</h3>
        <ul className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800 bg-zinc-950/80">
          {list.discarded.map((draft) => (
            <Row key={draft.draftId} pictureKey={draft.draftId} load={() => readDiscarded(draft.draftId, draft.sourceMapId)} title={draft.baseName}
              note={[t('discarded on {time}', { time: momentOf(draft.discardedAt!) }), polygons(draft.polygonCount)].join(' · ')}>
              <button type="button" className={ACTION} disabled={opening} title={t('Opens it in the place of the map in the editor. Unsaved changes of that map go to this list.')}
                onClick={() => { setOpening(true); setProblem(''); onOpenDraft(draft).catch((err) => setProblem(reasonOf(err))).finally(() => setOpening(false)); }}><FilePenLine size={11} />{t('Open')}</button>
            </Row>
          ))}
        </ul>
      </>}
      {compared && createPortal(<Suspense fallback={null}><VersionCompare version={compared} time={momentOf(compared.savedAt)} map={map} onClose={() => setCompared(undefined)} /></Suspense>, document.body)}
    </section>
  );
}
