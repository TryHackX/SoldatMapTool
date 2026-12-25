import { allowedKeys, assignKey, defaultKeys, saveToolKeys, useToolKeys } from '../shortcutBindings';
import React from 'react';
import { Keyboard, X } from 'lucide-react';
import { t, type TextKey } from '../../i18n';
import { useModalDismiss } from '../../utils/useModalDismiss';
import { EDITOR_TOOLS } from './EditorToolRail';

const GROUPS: ReadonlyArray<{ title: TextKey; rows: ReadonlyArray<[keys: string | { text: TextKey }, what: TextKey]> }> = [
  {
    title: 'file_and_history',
    rows: [
      ['Ctrl+S', 'save_the_project_or_current_pms_map'],
      ['Ctrl+Shift+S', 'export_pms'],
      ['Ctrl+Z / Ctrl+Y', 'undo_redo'],
      ['Ctrl+K', 'command_palette'],
      ['? / F1', 'this_list'],
    ],
  },
  {
    title: 'selection',
    rows: [
      [{ text: 'click_shift_click' }, 'select_add_remove'],
      [{ text: 'repeat_click' }, 'next_object_under_the_cursor'],
      [{ text: 'alt_click' }, 'take_out_of_the_selection_or_take'],
      [{ text: 'right_click' }, 'what_can_be_done_here'],
      ['Ctrl+A', 'select_all'],
      ['Ctrl+Shift+A', 'select_similar_same_image_type_path'],
      ['Ctrl+I', 'invert_selection'],
      [{ text: 'double_click' }, 'into_a_group_to_its_single_objects'],
      ['Backspace', 'remove_last_drawing_point'],
      ['Esc', 'take_back_a_drag_cancel_the_drawing'],
    ],
  },
  {
    title: 'editing',
    rows: [
      [{ text: 'arrows_shift' }, 'nudge_by_1_unit_by_the_grid_size'],
      ['Ctrl+C / Ctrl+V', 'copy_paste_also_between_maps'],
      ['Ctrl+D', 'duplicate'],
      ['Ctrl+G', 'make_a_group_of_the_selected_objects'],
      ['Ctrl+Shift+G', 'take_the_group_apart'],
      ['Delete', 'delete'],
      ['[ / ]', 'smaller_larger_brush_radius'],
      ['; / \'', 'turn_15_left_right'],
      [{ text: 'pgup_pgdn_shift' }, 'draw_order_one_step_to_the_front_back'],
      [{ text: 'alt_wheel' }, 'scale_sceneries_alt_shift_wheel_turn'],
      ['1–9 / 0', 'in_draw_a_part_again_a_drawing_the_map'],
    ],
  },
  {
    title: 'view',
    rows: [
      [{ text: 'wheel' }, 'zoom_at_the_cursor'],
      [{ text: 'space_drag_middle_button' }, 'pan'],
      ['Shift+F', 'zoom_to_the_selection'],
      ['Home', 'zoom_to_the_whole_map'],
      ['F4', 'hide_show_the_side_panels'],
      ['G', 'snap_to_grid_on_off'],
      ['F2', 'show_hide_the_overlay'],
    ],
  },
];

/** Every editor shortcut in one place (opened with ? or F1) */
export const EditorShortcutsModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const backdropProps = useModalDismiss(open, onClose);
  const keys = useToolKeys();
  if (!open) return null;
  const kbd = (k: string) => (
    <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-700 text-zinc-200 whitespace-nowrap">
      {k}
    </kbd>
  );
  return (
    <div {...backdropProps} aria-label={t('keyboard_shortcuts')} className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[85vh] overflow-y-auto bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl">
        <div className="px-5 py-3 border-b border-zinc-800 flex items-center justify-between sticky top-0 bg-zinc-900">
          <h2 className="text-sm font-bold text-zinc-100 flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-cyan-300" />
            {t('keyboard_shortcuts')}
          </h2>
          <button type="button" onClick={onClose} aria-label={t('close')} className="text-zinc-400 hover:text-zinc-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
          <section className="space-y-1.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">{t('tools')}</h3>
            <p className="text-zinc-400">{t('choosing_an_assigned_letter_swaps')}</p>
            {EDITOR_TOOLS.map((tool) => (
              <div key={tool.id} className="flex items-center justify-between gap-3">
                <span className="text-zinc-300 truncate">{t(tool.label)}</span>
                <select aria-label={t(tool.label)} className="bg-zinc-950 border border-zinc-700 rounded px-2 py-0.5 font-mono"
                  value={keys[tool.id]} onChange={e => saveToolKeys(assignKey(keys, tool.id, e.target.value))}>
                  {allowedKeys.map(key => <option key={key}>{key}</option>)}
                </select>
              </div>
            ))}
            <button className="text-cyan-300" onClick={() => saveToolKeys(defaultKeys)}>{t('restore_default_keys')}</button>
          </section>
          {GROUPS.map((g) => (
            <section key={g.title} className="space-y-1.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">{t(g.title)}</h3>
              {g.rows.map(([keys, what]) => (
                <div key={what} className="flex items-center justify-between gap-3">
                  <span className="text-zinc-300">{t(what)}</span>
                  {kbd(typeof keys === 'string' ? keys : t(keys.text))}
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
};
