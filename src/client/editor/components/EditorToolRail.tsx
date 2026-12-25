import { toolGlyphs } from '../toolIcons';
import { useToolKeys } from '../shortcutBindings';
import React from 'react';
import {
  Bot,
  Mountain,
  ChevronRight,
  CircleDot,
  Filter,
  Flag,
  Gamepad2,
  Grid,
  Hexagon,
  Image as ImageIcon,
  LassoSelect,
  MousePointer2,
  Paintbrush,
  Pentagon,
  Ruler,
  Shapes,
  Sun,
  Triangle,
  Wand2,
  Waypoints,
} from 'lucide-react';
import { MenuButton, MenuItem } from '../../components/Menu';
import { t, type TextKey } from '../../i18n';
import { EditorToolId, SelectionFilterMode } from '../types';

export interface EditorToolDescriptor {
  id: EditorToolId;
  label: TextKey;
  hint: TextKey;
  group: 'select' | 'polygon' | 'appearance' | 'scenery' | 'entity' | 'measure';
  icon: React.ReactNode;
}

export const EDITOR_TOOLS: ReadonlyArray<EditorToolDescriptor> = [
  {
    id: 'select',
    label: 'select_and_move',
    hint: 'click_or_drag_a_box_to_select_click',
    group: 'select',
    icon: <MousePointer2 className="w-4 h-4" />,
  },
  {
    id: 'lasso',
    label: 'lasso',
    hint: 'draw_freehand_lasso_to_select_shift_adds',
    group: 'select',
    icon: <LassoSelect className="w-4 h-4" />,
  },
  {
    id: 'vertex',
    label: 'edit_corners',
    hint: 'select_and_drag_corners_shared_ones_move',
    group: 'select',
    icon: <Waypoints className="w-4 h-4" />,
  },
  {
    id: 'poly_tri',
    label: 'polygon_triangle',
    hint: 'click_3_points_to_make_a_triangle_right',
    group: 'polygon',
    icon: <Triangle className="w-4 h-4" />,
  },
  {
    id: 'poly_strip',
    label: 'polygon_strip',
    hint: 'click_3_points_then_every_click_adds',
    group: 'polygon',
    icon: <Shapes className="w-4 h-4" />,
  },
  {
    id: 'poly_fan',
    label: 'polygon_fan',
    hint: 'the_first_click_sets_the_middle_further',
    group: 'polygon',
    icon: <Hexagon className="w-4 h-4" />,
  },
  {
    id: 'poly_shape',
    label: 'polygon_shapes',
    hint: 'in_the_inspector_choose_box_free_ramp',
    group: 'polygon',
    icon: <Pentagon className="w-4 h-4" />,
  },
  {
    id: 'poly_laser',
    label: 'polygon_laser',
    hint: 'draw_a_shape_by_hand_as_with_the_lasso',
    group: 'polygon',
    icon: <Wand2 className="w-4 h-4" />,
  },
  {
    id: 'climb_tunnel',
    label: 'build_climb_tunnel',
    hint: 'draw_the_centre_of_your_tunnel_then',
    group: 'polygon',
    icon: <Mountain className="w-4 h-4" />,
  },
  {
    id: 'color_brush',
    label: 'colour_brush',
    hint: 'drag_to_paint_colours_or_polygon_types',
    group: 'appearance',
    icon: <Paintbrush className="w-4 h-4" />,
  },
  {
    id: 'light',
    label: 'light_on_the_corners',
    hint: 'click_or_drag_to_light_the_corners',
    group: 'appearance',
    icon: <Sun className="w-4 h-4" />,
  },
  {
    id: 'uv',
    label: 'move_the_texture_uv',
    hint: 'drag_a_polygon_to_move_its_texture_shift',
    group: 'appearance',
    icon: <Grid className="w-4 h-4" />,
  },
  {
    id: 'scenery',
    label: 'scenery_tools',
    hint: 'click_empty_space_or_ctrl_click_to_stamp',
    group: 'scenery',
    icon: <ImageIcon className="w-4 h-4" />,
  },
  {
    id: 'spawn',
    label: 'place_spawn_flag_or_bonus',
    hint: 'choose_spawn_or_item_type',
    group: 'entity',
    icon: <Flag className="w-4 h-4" />,
  },
  {
    id: 'collider',
    label: 'place_collider',
    hint: 'click_to_place_a_round_collider_and_drag',
    group: 'entity',
    icon: <CircleDot className="w-4 h-4" />,
  },
  {
    id: 'waypoint',
    label: 'bot_paths',
    hint: 'click_to_place_or_select_a_waypoint',
    group: 'entity',
    icon: <Bot className="w-4 h-4" />,
  },
  {
    id: 'ruler',
    label: 'distance_ruler',
    hint: 'click_and_drag_to_measure_a_distance',
    group: 'measure',
    icon: <Ruler className="w-4 h-4" />,
  },
  {
    id: 'playtest',
    label: 'test_with_a_soldier',
    hint: 'the_soldier_moves_as_in_the_game_wasd',
    group: 'measure',
    icon: <Gamepad2 className="w-4 h-4" />,
  },
];

/** The groups that stand behind one button */
const FOLDED: Partial<Record<EditorToolDescriptor['group'], TextKey>> = { polygon: 'polygons_2', appearance: 'paint', entity: 'objects' };

const FILTERS: ReadonlyArray<[SelectionFilterMode, TextKey]> = [
  ['all', 'everything'],
  ['polygons', 'polygons_2'],
  ['sceneries', 'sceneries_2'],
  ['entities', 'spawns_colliders_and_bots'],
];

const ToolIcon: React.FC<{ tool: EditorToolDescriptor }> = ({ tool }) => (
  <span aria-hidden="true" className="studio-icon">
    {tool.icon}<i>{String.fromCodePoint(toolGlyphs[tool.id])}</i>
  </span>
);

const buttonStyle = (active: boolean) => `relative rounded-lg flex flex-col items-center justify-center border transition-colors cursor-pointer ${
  active
    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50 shadow-sm shadow-cyan-950'
    : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/80 border-transparent'
}`;

interface EditorToolRailProps {
  activeTool: EditorToolId;
  onSelectTool: (tool: EditorToolId) => void;
  selectionFilter: SelectionFilterMode;
  onChangeSelectionFilter: (mode: SelectionFilterMode) => void;
}

export const EditorToolRail: React.FC<EditorToolRailProps> = ({ activeTool, onSelectTool, selectionFilter, onChangeSelectionFilter }) => {
  const keys = useToolKeys();
  const filtered = selectionFilter !== 'all';

  const group = (first: EditorToolDescriptor, name: TextKey) => {
    const tools = EDITOR_TOOLS.filter((tool) => tool.group === first.group);
    const active = tools.find((tool) => tool.id === activeTool);
    return (
      <MenuButton
        side="right"
        name={active ? `${t(name)}: ${t(active.label)}` : t(name)}
        title={tools.map((tool) => `${t(tool.label)} [${keys[tool.id]}]`).join('\n')}
        className={buttonStyle(!!active) + ' w-11 h-10 gap-0.5'}
        button={<>
          <ToolIcon tool={active ?? first} />
          <span className="text-[9px] font-semibold leading-none">{t(name)}</span>
          <ChevronRight className="absolute right-0 top-0.5 w-2.5 h-2.5 opacity-65" />
        </>}
      >
        {tools.map((tool) => (
          <MenuItem key={tool.id} radio checked={tool.id === activeTool} icon={<ToolIcon tool={tool} />} keys={keys[tool.id]} title={t(tool.hint)} onSelect={() => onSelectTool(tool.id)}>
            {t(tool.label)}
          </MenuItem>
        ))}
      </MenuButton>
    );
  };

  return (
    <aside className="w-[52px] shrink-0 bg-zinc-950 border-r border-zinc-800/90 py-2 flex flex-col items-center gap-1 select-none overflow-y-auto">
      {EDITOR_TOOLS.map((tool, i) => {
        const previous = EDITOR_TOOLS[i - 1];
        const folded = FOLDED[tool.group];
        const starts = previous?.group !== tool.group;
        if (folded && !starts) return null;
        const active = activeTool === tool.id;
        return (
          <React.Fragment key={tool.id}>
            {previous && starts && (previous.group === 'select' || tool.group === 'measure') && <div className="w-6 h-px shrink-0 bg-zinc-800 my-0.5" />}
            {folded ? group(tool, folded) : (
              <div className="flex items-stretch">
                <button
                  type="button"
                  onClick={() => onSelectTool(tool.id)}
                  aria-label={`${t(tool.label)} (${keys[tool.id]})`}
                  aria-pressed={active}
                  title={`${t(tool.label)} [${keys[tool.id]}]\n${t(tool.hint)}`}
                  className={buttonStyle(active) + ' w-8 h-8'}
                >
                  <ToolIcon tool={tool} />
                  <span className="absolute right-0.5 bottom-0 text-[8px] font-mono opacity-65">{keys[tool.id]}</span>
                </button>
                {tool.id === 'select' && (
                  <MenuButton
                    side="right"
                    name={t('selection_filter')}
                    title={t('choose_what_clicking_the_box')}
                    className={`w-3.5 rounded flex items-center justify-center cursor-pointer ${filtered ? 'bg-amber-500/25 text-amber-200' : 'text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800/80'}`}
                    button={filtered ? <Filter className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                  >
                    {FILTERS.map(([mode, label]) => (
                      <MenuItem key={mode} radio checked={selectionFilter === mode} onSelect={() => onChangeSelectionFilter(mode)}>{t(label)}</MenuItem>
                    ))}
                  </MenuButton>
                )}
              </div>
            )}
          </React.Fragment>
        );
      })}
    </aside>
  );
};
