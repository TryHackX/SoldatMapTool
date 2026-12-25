import { useToolKeys } from '../shortcutBindings';
import React, { useMemo } from 'react';
import { CommandPalette } from '../../components/CommandPalette';
import { t } from '../../i18n';
import type { PaletteCommand } from '../../utils/commandSearch';
import { RenderLayerVisibility } from '../../renderer/types';
import { countSelectedObjects, isSelectionEmpty } from '../EditorDocument';
import { EDITOR_TOOLS } from './EditorToolRail';
import { EditorSelection, EditorSnapSettings, EditorToolId, RightDockTab } from '../types';

export interface CommandPaletteAction extends Omit<PaletteCommand, 'missing'> {
  /** What has to be selected; without it the command is greyed out and says so */
  needs?: 'polygons' | 'objects' | 'anything';
}

/** What the user has to select before the command can run, or null */
function missingFor(needs: CommandPaletteAction['needs'], selection: EditorSelection): string | null {
  if (needs === 'polygons') return selection.polygons.length ? null : t('select_polygons_first');
  if (needs === 'objects' && !countSelectedObjects(selection)) return t('select_an_object_first');
  if (needs === 'anything' && isSelectionEmpty(selection)) return t('select_an_object_first');
  return null;
}

interface EditorCommandPaletteProps {
  open: boolean;
  onClose: () => void;
  selection: EditorSelection;
  layers: RenderLayerVisibility;
  onChangeLayers: (next: RenderLayerVisibility) => void;
  snap: EditorSnapSettings;
  onChangeSnap: (next: EditorSnapSettings) => void;
  onSelectTool: (tool: EditorToolId) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onSelectAll: () => void;
  onWorldAlignUvs: () => void;
  onFlipWinding: () => void;
  onOpenSymmetry: () => void;
  onOpenImageTrace: () => void;
  onApplyGrassCrust: () => void;
  onApplyReliefShading: () => void;
  onSubdividePolygons: () => void;
  onGenerateIsland: () => void;
  onOpenSave: () => void;
  onOpenNewMap: () => void;
  onSelectRightTab: (tab: RightDockTab) => void;
  extraActions?: CommandPaletteAction[];
}

export const EditorCommandPalette: React.FC<EditorCommandPaletteProps> = ({
  open,
  onClose,
  selection,
  layers,
  onChangeLayers,
  snap,
  onChangeSnap,
  onSelectTool,
  onUndo,
  onRedo,
  onDuplicate,
  onDelete,
  onSelectAll,
  onWorldAlignUvs,
  onFlipWinding,
  onOpenSymmetry,
  onOpenImageTrace,
  onApplyGrassCrust,
  onApplyReliefShading,
  onSubdividePolygons,
  onGenerateIsland,
  onOpenSave,
  onOpenNewMap,
  onSelectRightTab,
  extraActions,
}) => {
  const keys = useToolKeys();
  const actions: CommandPaletteAction[] = useMemo(() => {
    const toolActions: CommandPaletteAction[] = EDITOR_TOOLS.map((tool) => ({
      id: `tool_${tool.id}`,
      label: t(tool.label),
      category: t('tools'),
      shortcut: keys[tool.id],
      run: () => onSelectTool(tool.id),
    }));

    const coreActions: CommandPaletteAction[] = [
      {
        id: 'act_save',
        label: t('save_map_pms'),
        category: t('file'),
        shortcut: 'Ctrl+Shift+S',
        run: onOpenSave,
      },
      {
        id: 'act_new_map',
        label: t('create_an_ai_map_or_a_blank_map'),
        category: t('file'),
        run: onOpenNewMap,
      },
      {
        id: 'act_image_trace',
        label: t('image_to_polygons'),
        category: t('moving_turning_and_shapes'),
        run: onOpenImageTrace,
      },
      {
        id: 'act_grass_crust',
        label: t('add_a_top_layer_to_the_upper_edges'),
        category: t('moving_turning_and_shapes'),
        run: onApplyGrassCrust,
      },
      {
        id: 'act_relief_shade',
        label: t('3d_shading_of_polygons'),
        category: t('moving_turning_and_shapes'),
        run: onApplyReliefShading,
      },
      {
        id: 'act_subdivide',
        label: t('divide_the_selected_polygons_1_4'),
        category: t('moving_turning_and_shapes'),
        needs: 'polygons',
        run: onSubdividePolygons,
      },
      {
        id: 'act_proc_island',
        label: t('make_an_island_or_a_rock'),
        category: t('moving_turning_and_shapes'),
        run: onGenerateIsland,
      },
      {
        id: 'act_symmetry',
        label: t('mirror_and_symmetry'),
        category: t('moving_turning_and_shapes'),
        run: onOpenSymmetry,
      },
      {
        id: 'act_world_uv',
        label: t('align_the_texture_to_the_map'),
        category: t('moving_turning_and_shapes'),
        needs: 'polygons',
        run: onWorldAlignUvs,
      },
      {
        id: 'act_flip_winding',
        label: t('make_polygons_clockwise'),
        category: t('moving_turning_and_shapes'),
        run: onFlipWinding,
      },
      {
        id: 'act_undo',
        label: t('undo'),
        category: t('edit'),
        shortcut: 'Ctrl+Z',
        run: onUndo,
      },
      {
        id: 'act_redo',
        label: t('redo'),
        category: t('edit'),
        shortcut: 'Ctrl+Y',
        run: onRedo,
      },
      {
        id: 'act_dup',
        label: t('duplicate_selection'),
        category: t('edit'),
        shortcut: 'Ctrl+D',
        needs: 'objects',
        run: onDuplicate,
      },
      {
        id: 'act_del',
        label: t('delete_selection'),
        category: t('edit'),
        shortcut: 'Del',
        needs: 'anything',
        run: onDelete,
      },
      {
        id: 'act_sel_all',
        label: t('select_all_unlocked_objects'),
        category: t('edit'),
        shortcut: 'Ctrl+A',
        run: onSelectAll,
      },
      {
        id: 'act_toggle_grid_snap',
        label: t('snap_to_the_grid_on_or_off'),
        category: t('snapping'),
        shortcut: 'G',
        run: () => onChangeSnap({ ...snap, snapToGrid: !snap.snapToGrid }),
      },
      ...[4, 8, 16, 32, 64, 128].map((gs) => ({
        id: `snap_grid_${gs}`,
        label: t('set_grid_size_to_size_units', { size: gs }),
        category: t('snapping'),
        run: () => onChangeSnap({ ...snap, snapToGrid: true, gridSize: gs }),
      })),
      {
        id: 'view_wireframe',
        label: t('show_or_hide_the_wireframe'),
        category: t('layers'),
        run: () => onChangeLayers({ ...layers, showWireframe: !layers.showWireframe }),
      },
      {
        id: 'view_outline',
        label: t('show_or_hide_the_terrain_outline'),
        category: t('layers'),
        run: () => onChangeLayers({ ...layers, showOutline: !layers.showOutline }),
      },
      {
        id: 'view_polytypes',
        label: t('show_or_hide_polygon_types'),
        category: t('layers'),
        run: () => onChangeLayers({ ...layers, showPolyTypes: !layers.showPolyTypes }),
      },
      {
        id: 'view_waypoints',
        label: t('show_or_hide_bot_paths'),
        category: t('layers'),
        run: () => onChangeLayers({ ...layers, showWaypoints: !layers.showWaypoints }),
      },
      {
          id: 'poly_fixer',
          label: t('poly_fixer'),

          category: t('panels'),
          run: () => onSelectRightTab('poly_fixer'),
        },
        {
          id: 'panel_validation',
        label: t('open_the_check_of_the_map'),
        category: t('panels'),
        run: () => onSelectRightTab('validation'),
      },
      {
        id: 'panel_history',
        label: t('open_the_history_of_changes'),
        category: t('panels'),
        run: () => onSelectRightTab('history'),
      },
    ];

    return [...toolActions, ...coreActions, ...(extraActions ?? [])];
  }, [
    keys,
    extraActions,
    layers,
    onChangeLayers,
    snap,
    onChangeSnap,
    onSelectTool,
    onUndo,
    onRedo,
    onDuplicate,
    onDelete,
    onSelectAll,
    onWorldAlignUvs,
    onFlipWinding,
    onOpenSymmetry,
    onOpenImageTrace,
    onApplyGrassCrust,
    onApplyReliefShading,
    onSubdividePolygons,
    onGenerateIsland,
    onOpenSave,
    onOpenNewMap,
    onSelectRightTab,
  ]);

  const commands = useMemo(() => actions.map(({ needs, ...action }) => ({ ...action, missing: missingFor(needs, selection) })), [actions, selection]);
  return <CommandPalette open={open} onClose={onClose} commands={commands} placeholder={t('type_a_command_a_tool_or_a_shortcut')} />;
};
