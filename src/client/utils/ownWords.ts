import { useCallback, useMemo, useRef, useState } from 'react';
import type { MapCompactEntry } from '@shared/apiTypes';
import type { JudgedMap, TrainingCategory, TrainingEdit, TrainingEditResult, TrainingRef } from '@shared/trainingLabels';
import { formatStars, name as categoryName } from '../components/TrainingMapReview';
import type { LibraryNote } from '../components/UndoBar';
import { t } from '../i18n';
import { postJob } from './jobRequest';

/** What a key says of a map: its stars, or that it is excluded. Digits count by their place, so Shift+4 reads as 4 on any layout,
 * and takes off half a star. A key of the number block that moves instead, without Num Lock, says nothing. */
export function wordOfKey(e: Pick<KeyboardEvent, 'code' | 'key' | 'shiftKey'>): { rating: number } | 'exclude' | undefined {
  const [, digit] = /^Digit([0-5])$/.exec(e.code) ?? /^Numpad([0-5])$/.exec(/^\d$/.test(e.key) ? e.code : '') ?? [];
  if (digit) return { rating: Number(digit) - (e.shiftKey && digit !== '0' ? .5 : 0) };
  return !e.shiftKey && e.key.toLowerCase() === 'x' ? 'exclude' : undefined;
}

const ask = <T,>(what: 'map' | 'edit', body: unknown) => postJob<T>('/api/library/training/' + what, body, AbortSignal.timeout(30000));

function errorText(error: unknown): string {
  switch ((error as Error)?.message) {
    case 'conflict': return t('Your word on this map was changed in another window. This is what is saved now.');
    case 'changed': return t('The file of this map changed. Press Refresh at the top and try again.');
    case 'missing': return t('Your ratings and categories are missing. Open “Rate and sort” above the list to bring them back.');
    default: return t('This could not be saved. You see what is saved now.');
  }
}

/** A map with his word on it as the screen shows it; what the screen does not know is left out */
export type ShownMap = TrainingRef & Pick<MapCompactEntry, 'baseName' | 'rating' | 'excluded'> & { categoryId?: number };
type Word = { rating?: number; categoryId?: number };

const excludeCategory = (categories: TrainingCategory[]) => categories.find((c) => c.builtIn && c.mode === 'exclude');
const isExcluded = ({ map, categories }: JudgedMap) => categories.find((c) => c.id === map.categoryId)?.mode === 'exclude';

/**
 * His stars, categories and exclusions given in the library: on a row, with a key or in the details. They are saved one after
 * another, each checked against the revision the one before it made, and each is a step that can be undone.
 */
export function useOwnWords({ patch, note, onSaved }: {
  /** Shows his word in the row of the map, or the part of it that is given */
  patch: (id: string, word: Pick<MapCompactEntry, 'rating' | 'excluded'>) => void;
  note: (step: LibraryNote) => void;
  /** `others`: the rows of further maps may say something else now */
  onSaved: (revision: number, others: boolean) => void;
}) {
  const line = useRef({ last: Promise.resolve() as Promise<unknown>, revision: undefined as number | undefined, categories: [] as TrainingCategory[], waiting: new Map<string, { edits: number; failed?: boolean }>() });
  /** What he said last of a map, until it was read again */
  const [given, setGiven] = useState<Record<string, Word>>({});
  /** Maps with the ground of the one he excluded last, which he has not judged */
  const [copies, setCopies] = useState<{ of: string; maps: NonNullable<TrainingEditResult['copies']> }>();
  /** Counts the saved words and those taken back: then the open map is read again */
  const [saved, setSaved] = useState(0);
  const page = useRef({ patch, note, onSaved });
  page.current = { patch, note, onSaved };

  const inLine = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const next = line.current.last.then(work);
    line.current.last = next.catch(() => undefined);
    return next;
  }, []);
  /** What is saved of the map now. Only for work that stands in line. */
  const look = useCallback(async (id: string): Promise<JudgedMap> => {
    const now = await ask<JudgedMap>('map', { id });
    line.current.revision = now.revision;
    line.current.categories = now.categories;
    if (!line.current.waiting.has(id)) {
      setGiven(({ [id]: _, ...others }) => others);
      page.current.patch(id, { rating: now.map.rating || undefined, excluded: isExcluded(now) || undefined });
    }
    return now;
  }, []);
  /** Reads a map after the edits before it; nothing when it is not `wanted` any more */
  const read = useCallback((id: string, wanted: () => boolean) => inLine(async () => (wanted() ? look(id) : undefined)), [inLine, look]);

  const save = useCallback((map: ShownMap, edit: TrainingEdit | 'exclude') => {
    const { id, crc32, fileSize, baseName } = map, now = line.current, target = [{ id, crc32, fileSize }];
    const ids = edit !== 'exclude' && edit.kind === 'assign' && Array.isArray(edit.target) ? edit.target.map((one) => one.id) : [id], lifted = edit !== 'exclude' && edit.kind === 'assign' && !!edit.lift;
    const own = edit === 'exclude' ? { categoryId: excludeCategory(now.categories)?.id }
      : edit.kind === 'assign' && ids[0] === id ? { rating: edit.rating, categoryId: edit.categoryId } : {};
    const word: Word = Object.fromEntries(Object.entries(own).filter(([, value]) => value !== undefined));
    if (Object.keys(word).length) setGiven((all) => ({ ...all, [id]: { ...all[id], ...word } }));
    page.current.patch(id, { rating: (word.rating ?? map.rating) || undefined,
      excluded: edit === 'exclude' || (word.categoryId === undefined ? map.excluded : word.categoryId === excludeCategory(now.categories)?.id) || undefined });
    setCopies(undefined);
    const waiting = now.waiting.get(id) ?? { edits: 0 };
    waiting.edits++;
    now.waiting.set(id, waiting);
    void inLine(async () => {
      // Something else may have been rated meanwhile. Only another word on this very map is worth a question.
      const check = async () => {
        const there = await look(id);
        if ((map.rating !== undefined && there.map.rating !== map.rating) || (map.categoryId !== undefined && there.map.categoryId !== map.categoryId)
          || (map.excluded !== undefined && isExcluded(there) !== map.excluded)) throw new Error('conflict');
        return there;
      };
      try {
        // Of a map outside the list the page does not know his word, so it asks whether this is a new one
        const unknown = edit === 'exclude' ? map.excluded === undefined : edit.kind === 'assign' && edit.rating !== undefined && map.rating === undefined;
        const there = now.revision === undefined || !now.categories.length || unknown ? await check() : undefined;
        if (there && (edit === 'exclude' ? isExcluded(there) : unknown && edit.kind === 'assign' && there.map.rating === edit.rating)) return;
        const send = () => ask<TrainingEditResult>('edit', { revision: now.revision, edit: edit === 'exclude' ? { kind: 'assign', target, categoryId: excludeCategory(now.categories)!.id } : edit });
        const result = await send().catch(async (e) => {
          if ((e as Error).message !== 'conflict') throw e;
          await check();
          return send();
        });
        now.revision = result.revision;
        page.current.note({ text: textOf(baseName, edit, now.categories), undo: { step: result.revision }, revision: result.revision, undone: (revision) => {
          now.revision = revision ?? now.revision;
          for (const one of ids) void read(one, () => true).catch(() => { /* The next look at the map shows it */ });
          setSaved((n) => n + 1);
          if (revision !== undefined) page.current.onSaved(revision, lifted);
        } });
        for (const one of ids) if (one !== id) page.current.patch(one, { excluded: true });
        if (result.copies) setCopies({ of: id, maps: result.copies });
        page.current.onSaved(result.revision, lifted);
      } catch (e) {
        waiting.failed = true;
        page.current.note({ text: `${baseName}: ${errorText(e)}` });
      } finally {
        if (!--waiting.edits) now.waiting.delete(id);
      }
      if (waiting.failed && !waiting.edits) await look(id).catch(() => page.current.patch(id, { rating: map.rating || undefined, excluded: map.excluded }));
      setSaved((n) => n + 1);
    });
  }, [inLine, look, read]);

  // One object while nothing of it changes: the panels that get it are drawn again only then
  return useMemo(() => ({
    given, copies, saved, read, save,
    /** Does something after everything he said so far is saved, and before what he says from here on */
    inLine,
    /** Stars or the exclusion from a row or a key. What already stands there is no step. */
    say: (map: ShownMap, word: { rating: number } | 'exclude') => {
      if (word === 'exclude' ? !map.excluded : word.rating !== map.rating)
        save(map, word === 'exclude' ? word : { kind: 'assign', target: [{ id: map.id, crc32: map.crc32, fileSize: map.fileSize }], rating: word.rating });
    },
  }), [given, copies, saved, read, save, inLine]);
}

/** What was done, for the bar with "Undo" */
function textOf(map: string, edit: TrainingEdit | 'exclude', categories: TrainingCategory[]): string {
  if (edit !== 'exclude' && edit.kind === 'assign') {
    if (edit.lift) return t('Exclusion lifted · {map}', { map });
    const category = categories.find((c) => c.id === edit.categoryId);
    if (category?.mode !== 'exclude') return [map, category && categoryName(category), edit.categoryId === 0 && t('No category of yours'),
      edit.rating ? formatStars(edit.rating) : edit.rating === 0 && t('Rating removed')].filter(Boolean).join(' · ');
  }
  return t('Excluded from training') + ' · ' + map;
}
