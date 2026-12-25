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
import { t } from '../../i18n';
import { EditorToolId, SelectionFilterMode } from '../types';

export interface EditorToolDescriptor {
  id: EditorToolId;
  labelEn: string;
  hintEn: string;
  group: 'select' | 'polygon' | 'appearance' | 'scenery' | 'entity' | 'measure';
  icon: React.ReactNode;
}

export const EDITOR_TOOLS: ReadonlyArray<EditorToolDescriptor> = [
  {
    id: 'select',
    labelEn: 'Select & Transform',
    hintEn: 'Click or drag box to select • Repeat click to cycle overlapping objects • Drag gizmo handles to move/rotate/scale',
    group: 'select',
    icon: <MousePointer2 className="w-4 h-4" />,
  },
  {
    id: 'lasso',
    labelEn: 'Freehand Lasso',
    hintEn: 'Draw freehand lasso to select • Shift adds • Alt removes',
    group: 'select',
    icon: <LassoSelect className="w-4 h-4" />,
  },
  {
    id: 'vertex',
    labelEn: 'Vertex Edit',
    hintEn: 'Select & drag vertices (welded shared vertices move together) • Double-click an edge to split triangle',
    group: 'select',
    icon: <Waypoints className="w-4 h-4" />,
  },
  {
    id: 'poly_tri',
    labelEn: 'Polygon: Triangle',
    hintEn: 'Click 3 points to create a clockwise triangle • Right-click or Esc cancels draft',
    group: 'polygon',
    icon: <Triangle className="w-4 h-4" />,
  },
  {
    id: 'poly_strip',
    labelEn: 'Polygon: Strip',
    hintEn: 'Click 3 points, then each click extends a connected triangle strip • Right-click or Esc ends strip',
    group: 'polygon',
    icon: <Shapes className="w-4 h-4" />,
  },
  {
    id: 'poly_fan',
    labelEn: 'Polygon: Fan',
    hintEn: 'First click sets hub vertex, subsequent clicks fan triangles around hub • Right-click or Esc ends fan',
    group: 'polygon',
    icon: <Hexagon className="w-4 h-4" />,
  },
  {
    id: 'poly_shape',
    labelEn: 'Polygon shapes',
    hintEn: 'Choose Box, Free, Ramp or Spike in the Inspector.',
    group: 'polygon',
    icon: <Pentagon className="w-4 h-4" />,
  },
  {
    id: 'poly_laser',
    labelEn: 'Polygon: Laser Draw',
    hintEn: 'Draw a freehand laser stroke just like lasso selection to auto-simplify & triangulate into clockwise polygons',
    group: 'polygon',
    icon: <Wand2 className="w-4 h-4" />,
  },
  {
    id: 'climb_tunnel',
    labelEn: 'Build climb tunnel',
    hintEn: 'Draw the centre of your tunnel, then adjust its walls and obstacles in the Inspector.',
    group: 'polygon',
    icon: <Mountain className="w-4 h-4" />,
  },
  {
    id: 'color_brush',
    labelEn: 'Vertex Color Brush',
    hintEn: 'Drag to paint colors or polygon types • Alt+Click takes the color or type under the pointer • [ / ] changes radius',
    group: 'appearance',
    icon: <Paintbrush className="w-4 h-4" />,
  },
  {
    id: 'light',
    labelEn: 'Vertex Light Baker',
    hintEn: 'Click or drag to bake radial falloff lighting onto polygon vertices & sceneries',
    group: 'appearance',
    icon: <Sun className="w-4 h-4" />,
  },
  {
    id: 'uv',
    labelEn: 'Texture UV Tool',
    hintEn: 'Drag polygon to pan texture UV • Shift+Drag to scale UV • Alt+Drag to rotate UV',
    group: 'appearance',
    icon: <Grid className="w-4 h-4" />,
  },
  {
    id: 'scenery',
    labelEn: 'Scenery Studio',
    hintEn: 'Click empty space (or Ctrl+Click) to stamp, drag to draw it at any size (Shift: free stretch) • Alt+Wheel scales, Alt+Shift+Wheel turns • Click a scenery to select & move it • Alt+Click samples',
    group: 'scenery',
    icon: <ImageIcon className="w-4 h-4" />,
  },
  {
    id: 'spawn',
    labelEn: 'Place Spawn / Flag / Bonus',
    hintEn: 'Choose spawn or item type in the Inspector, then click on the map to place',
    group: 'entity',
    icon: <Flag className="w-4 h-4" />,
  },
  {
    id: 'collider',
    labelEn: 'Place Collider',
    hintEn: 'Click to place a round collider and drag to set its size. It stops bullets, soldiers walk through',
    group: 'entity',
    icon: <CircleDot className="w-4 h-4" />,
  },
  {
    id: 'waypoint',
    labelEn: 'Bot Waypoints',
    hintEn: 'Click to place or select waypoint • Shift+Click another waypoint to connect/disconnect • Alt+Shift+Click for 2-way link',
    group: 'entity',
    icon: <Bot className="w-4 h-4" />,
  },
  {
    id: 'ruler',
    labelEn: 'Distance Ruler',
    hintEn: 'Click and drag to measure distance & angle in Soldat world units',
    group: 'measure',
    icon: <Ruler className="w-4 h-4" />,
  },
  {
    id: 'playtest',
    labelEn: 'Playtest Soldier',
    hintEn: 'Live 60 FPS Soldat movement & jetpack sandbox • WASD/Arrows move & jump • Space/Shift jetpack • Click anywhere to teleport',
    group: 'measure',
    icon: <Gamepad2 className="w-4 h-4" />,
  },
];

/** The groups that stand behind one button */
const FOLDED: Partial<Record<EditorToolDescriptor['group'], string>> = { polygon: 'Polygons', appearance: 'Paint', entity: 'Objects' };

const FILTERS: ReadonlyArray<[SelectionFilterMode, string]> = [
  ['all', 'Everything'],
  ['polygons', 'Polygons'],
  ['sceneries', 'Sceneries'],
  ['entities', 'Spawns, colliders and bots'],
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

  const group = (first: EditorToolDescriptor, name: string) => {
    const tools = EDITOR_TOOLS.filter((tool) => tool.group === first.group);
    const active = tools.find((tool) => tool.id === activeTool);
    return (
      <MenuButton
        side="right"
        name={active ? `${t(name)}: ${t(active.labelEn)}` : t(name)}
        title={tools.map((tool) => `${t(tool.labelEn)} [${keys[tool.id]}]`).join('\n')}
        className={buttonStyle(!!active) + ' w-11 h-10 gap-0.5'}
        button={<>
          <ToolIcon tool={active ?? first} />
          <span className="text-[9px] font-semibold leading-none">{t(name)}</span>
          <ChevronRight className="absolute right-0 top-0.5 w-2.5 h-2.5 opacity-65" />
        </>}
      >
        {tools.map((tool) => (
          <MenuItem key={tool.id} radio checked={tool.id === activeTool} icon={<ToolIcon tool={tool} />} keys={keys[tool.id]} title={t(tool.hintEn)} onSelect={() => onSelectTool(tool.id)}>
            {t(tool.labelEn)}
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
                  aria-label={`${t(tool.labelEn)} (${keys[tool.id]})`}
                  aria-pressed={active}
                  title={`${t(tool.labelEn)} [${keys[tool.id]}]\n${t(tool.hintEn)}`}
                  className={buttonStyle(active) + ' w-8 h-8'}
                >
                  <ToolIcon tool={tool} />
                  <span className="absolute right-0.5 bottom-0 text-[8px] font-mono opacity-65">{keys[tool.id]}</span>
                </button>
                {tool.id === 'select' && (
                  <MenuButton
                    side="right"
                    name={t('Selection filter')}
                    title={t('Choose what clicking, the box and the lasso may select')}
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
