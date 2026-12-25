import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { TrainingCategory, TrainingEdit, TrainingMode } from '@shared/trainingLabels';
import { t } from '../i18n';
import { button, field, modeOptions, primary } from './TrainingMapReview';

/** Makes, renames and deletes the owner's own categories. */
export function CategoryManager({categories,save}: {
  categories: TrainingCategory[];
  save: (edit: TrainingEdit) => void;
}) {
  const [id,setId] = useState(0);
  const [title,setTitle] = useState('');
  const [mode,setMode] = useState<TrainingMode>('other');
  const current = categories.find(c => c.id === id);
  return <div className="space-y-2 border-y border-zinc-700 bg-zinc-950/60 p-3">
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1">{t('custom_categories')}
        <select className={field} value={id} onChange={e => {
          const selected = categories.find(c => c.id === Number(e.target.value));
          setId(selected?.id ?? 0); setTitle(selected?.name ?? ''); setMode(selected?.mode ?? 'other');
        }}>
          <option value="0">{t('new_category')}</option>
          {categories.filter(c => !c.builtIn).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="grid min-w-32 flex-1 gap-1">{t('category_name')}
        <input placeholder="Climb · Sprint" className={field} maxLength={60} value={title} onChange={e => setTitle(e.target.value)}/>
      </label>
      <label className="grid gap-1">{t('training_mode')}
        <select className={field} aria-label={t('training_mode')} value={mode} onChange={e => setMode(e.target.value as TrainingMode)}>{modeOptions}</select>
      </label>
      <button type="button" className={primary} disabled={!title.trim() || (current?.name === title.trim() && current.mode === mode)}
        onClick={() => save({kind:'category',id:current?.id,name:title,mode})}>
        {current ? t('update_category') : t('create_category')}
      </button>
      {current && <button type="button" disabled={!!current.count} className={button}
        onClick={() => save({kind:'remove',id:current.id})}><Trash2 size={14}/>{t('delete_empty_category')}</button>}
    </div>
    <p className="text-zinc-400">{current ? t('changes_affect_all_maps_in_this_category', {n:current.count}) :
      t('db_inf_htf_and_rscs_are_built_in_create')}</p>
  </div>;
}
