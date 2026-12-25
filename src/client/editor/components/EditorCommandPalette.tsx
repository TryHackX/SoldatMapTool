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
  if (needs === 'polygons') return selection.polygons.length ? null : t('Select polygons first');
  if (needs === 'objects' && !countSelectedObjects(selection)) return t('Select an object first');
  if (needs === 'anything' && isSelectionEmpty(selection)) return t('Select an object first');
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
      label: t(tool.labelEn),
      category: t('Tools'),
      shortcut: keys[tool.id],
      run: () => onSelectTool(tool.id),
    }));

    const coreActions: CommandPaletteAction[] = [
      {
        id: 'act_save',
        label: t('Save map (.pms)'),
        category: t('File'),
        shortcut: 'Ctrl+Shift+S',
        run: onOpenSave,
      },
      {
        id: 'act_new_map',
        label: t('Create an AI map or a blank map'),
        category: t('File'),
        run: onOpenNewMap,
      },
      {
        id: 'act_image_trace',
        label: t('Image → Polygons Vectorizer & Blueprint Underlay'),
        category: t('Transform & Geometry'),
        run: onOpenImageTrace,
      },
      {
        id: 'act_grass_crust',
        label: t('Generate Grass Surface Crust on Top Edges'),
        category: t('Transform & Geometry'),
        run: onApplyGrassCrust,
      },
      {
        id: 'act_relief_shade',
        label: t('Auto-Shade 3D Sun Relief on Polygons'),
        category: t('Transform & Geometry'),
        run: onApplyReliefShading,
      },
      {
        id: 'act_subdivide',
        label: t('Subdivide Selected Polygons (1 → 4)'),
        category: t('Transform & Geometry'),
        needs: 'polygons',
        run: onSubdividePolygons,
      },
      {
        id: 'act_proc_island',
        label: t('Generate Procedural Floating Island / Rock'),
        category: t('Transform & Geometry'),
        run: onGenerateIsland,
      },
      {
        id: 'act_symmetry',
        label: t('Horizontal Symmetry & Mirror'),
        category: t('Transform & Geometry'),
        run: onOpenSymmetry,
      },
      {
        id: 'act_world_uv',
        label: t('World-align UVs'),
        category: t('Transform & Geometry'),
        needs: 'polygons',
        run: onWorldAlignUvs,
      },
      {
        id: 'act_flip_winding',
        label: t('Make polygons clockwise'),
        category: t('Transform & Geometry'),
        run: onFlipWinding,
      },
      {
        id: 'act_undo',
        label: t('Undo'),
        category: t('Edit'),
        shortcut: 'Ctrl+Z',
        run: onUndo,
      },
      {
        id: 'act_redo',
        label: t('Redo'),
        category: t('Edit'),
        shortcut: 'Ctrl+Y',
        run: onRedo,
      },
      {
        id: 'act_dup',
        label: t('Duplicate selection'),
        category: t('Edit'),
        shortcut: 'Ctrl+D',
        needs: 'objects',
        run: onDuplicate,
      },
      {
        id: 'act_del',
        label: t('Delete selection'),
        category: t('Edit'),
        shortcut: 'Del',
        needs: 'anything',
        run: onDelete,
      },
      {
        id: 'act_sel_all',
        label: t('Select all unlocked objects'),
        category: t('Edit'),
        shortcut: 'Ctrl+A',
        run: onSelectAll,
      },
      {
        id: 'act_toggle_grid_snap',
        label: t('Toggle Grid Snap'),
        category: t('Snapping'),
        shortcut: 'G',
        run: () => onChangeSnap({ ...snap, snapToGrid: !snap.snapToGrid }),
      },
      ...[4, 8, 16, 32, 64, 128].map((gs) => ({
        id: `snap_grid_${gs}`,
        label: t('Set grid size to {size} units', { size: gs }),
        category: t('Snapping'),
        run: () => onChangeSnap({ ...snap, snapToGrid: true, gridSize: gs }),
      })),
      {
        id: 'view_wireframe',
        label: t('Toggle Polygon Wireframe'),
        category: t('Layers'),
        run: () => onChangeLayers({ ...layers, showWireframe: !layers.showWireframe }),
      },
      {
        id: 'view_outline',
        label: t('Toggle Terrain Outline'),
        category: t('Layers'),
        run: () => onChangeLayers({ ...layers, showOutline: !layers.showOutline }),
      },
      {
        id: 'view_polytypes',
        label: t('Toggle Polygon Physics Overlay'),
        category: t('Layers'),
        run: () => onChangeLayers({ ...layers, showPolyTypes: !layers.showPolyTypes }),
      },
      {
        id: 'view_waypoints',
        label: t('Toggle Bot Waypoints Overlay'),
        category: t('Layers'),
        run: () => onChangeLayers({ ...layers, showWaypoints: !layers.showWaypoints }),
      },
      {
          id: 'poly_fixer',
          label: t('Poly Fixer'),

          category: t('Panels'),
          run: () => onSelectRightTab('poly_fixer'),
        },
        {
          id: 'panel_validation',
        label: t('Open live map validation report'),
        category: t('Panels'),
        run: () => onSelectRightTab('validation'),
      },
      {
        id: 'panel_history',
        label: t('Open Undo / Redo History timeline'),
        category: t('Panels'),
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
  return <CommandPalette open={open} onClose={onClose} commands={commands} placeholder={t('Type a command, tool, or shortcut...')} />;
};
