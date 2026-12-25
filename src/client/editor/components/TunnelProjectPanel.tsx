import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Crosshair, Spline } from 'lucide-react';
import { TUNNEL_PALETTES, type TunnelPoint } from '@shared/climbTunnel';
import { TUNNEL_WIDTH_OFFSET_RANGE, type TunnelProject, type TunnelSectionChange, type TunnelSectionResult } from '@shared/tunnelProject';
import { locale, t, type TextKey } from '../../i18n';

export type SectionPreview =
  | { ok: true; changedPolygons: number }
  | Extract<TunnelSectionResult, { ok: false }>;

export interface TunnelProjectPanelProps {
  project: TunnelProject;
  knotIndex: number;
  point: TunnelPoint;
  landingHeight: number;
  landingReach: number;
  repairing?: boolean;
  bounce: number | null;
  widthOffset: number;
  preview: SectionPreview | null;
  locked: boolean;
  onSelectKnot: (index: number) => void;
  onChange: (patch: TunnelSectionChange) => void;
  onApply: () => void;
  onCancel: () => void;
  onFrame: () => void;
  comparing: boolean;
  onCompare: (open: boolean) => void;
  variants: ReactNode;
}

const inputStyle = 'w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-zinc-100 focus:border-cyan-400 focus:outline-none disabled:opacity-50';
const iconButton = 'rounded-md border border-zinc-700 p-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35';
const numberFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
const widthPresets = [
  { offset: -16, label: 'pinch' },
  { offset: 0, label: 'original_width' },
  { offset: 24, label: 'chamber' },
] as const satisfies ReadonlyArray<{ offset: number; label: TextKey }>;

function widthLabel(offset: number) {
  return t('map_units', { n: (offset > 0 ? '+' : '') + numberFormat.format(offset) });
}

function SectionWidth({ offset, onChange }: { offset: number; onChange: (value: number) => void }) {
  return <div className="space-y-1.5">
    <label className="block space-y-1.5">
      <span className="flex items-center justify-between gap-2">
        <span className="font-medium">{t('local_width_adjustment')}</span>
        <output className="font-mono text-cyan-200">{widthLabel(offset)}</output>
      </span>
      <input type="range" min={TUNNEL_WIDTH_OFFSET_RANGE.min} max={TUNNEL_WIDTH_OFFSET_RANGE.max} step={1}
        value={offset} aria-label={t('local_width_adjustment')} aria-valuetext={widthLabel(offset)}
        onChange={event => onChange(event.currentTarget.valueAsNumber)} className="block w-full accent-cyan-400"/>
    </label>
    <div className="grid grid-cols-3 gap-1">
      {widthPresets.map(preset => <button key={preset.offset} type="button" aria-pressed={preset.offset === offset}
        title={`${t(preset.label)} (${widthLabel(preset.offset)})`} onClick={() => onChange(preset.offset)}
        className={'rounded-md border px-1 py-1.5 text-xs ' + (preset.offset === offset
          ? 'border-cyan-400/60 bg-cyan-950 text-cyan-200' : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800')}>
        <span>{t(preset.label)}</span>
        <span aria-hidden="true" className="block font-mono text-[10px] opacity-80">{widthLabel(preset.offset)}</span>
      </button>)}
    </div>
    <p className="text-[11px] leading-relaxed text-zinc-400">{t('the_adjustment_tapers_to_zero_at_both')}</p>
  </div>;
}

function projectOverview(knots: readonly TunnelPoint[], point: TunnelPoint) {
  const left = Math.min(point.x, ...knots.map(p => p.x));
  const right = Math.max(point.x, ...knots.map(p => p.x));
  const top = Math.min(point.y, ...knots.map(p => p.y));
  const bottom = Math.max(point.y, ...knots.map(p => p.y));
  const scale = Math.min(524 / Math.max(1, right - left), 154 / Math.max(1, bottom - top));
  const project = (p: TunnelPoint) => ({
    x: 280 + (p.x - (left + right) / 2) * scale,
    y: 95 + (p.y - (top + bottom) / 2) * scale,
  });
  return { positions: knots.map(project), selected: project(point) };
}

function SectionOverview({ knots, knotIndex, point, pending, onSelect }: {
  knots: readonly TunnelPoint[]; knotIndex: number; point: TunnelPoint;
  pending: boolean; onSelect: (index: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { positions, selected } = useMemo(() => projectOverview(knots, point), [knots, point.x, point.y]);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, 560, 190);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#657983';
    ctx.beginPath();
    positions.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    ctx.stroke();
    const left = positions[knotIndex - 1], right = positions[knotIndex + 1];
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#67e8f9';
    ctx.beginPath();
    ctx.moveTo(left.x, left.y);
    ctx.lineTo(selected.x, selected.y);
    ctx.lineTo(right.x, right.y);
    ctx.stroke();
    function dot(p: TunnelPoint, color: string, radius: number) {
      if (!ctx) return;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    dot(positions[0], '#fda4af', 5);
    dot(positions[positions.length - 1], '#93c5fd', 5);
    dot(left, '#cffafe', 4);
    dot(right, '#cffafe', 4);
    dot(selected, '#07191d', 8);
    dot(selected, '#67e8f9', 5);
  }, [positions, selected, knotIndex]);

  // The adjacent native select offers the same navigation from a keyboard.
  return <canvas ref={canvas} width={560} height={190} role="img"
    aria-label={t('tunnel_overview_with_the_selected')}
    className={'block w-full rounded-md border border-zinc-700 bg-[#101c22] ' + (pending ? '' : 'cursor-pointer')}
    onClick={event => {
      if (pending) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - rect.left, y = event.clientY - rect.top;
      let closest = -1, distance = 14;
      for (let i = 1; i < positions.length - 1; i++) {
        const p = positions[i];
        const d = Math.hypot(p.x * rect.width / 560 - x, p.y * rect.height / 190 - y);
        if (d < distance) { distance = d; closest = i; }
      }
      if (closest >= 0 && closest !== knotIndex) onSelect(closest);
    }}/>;
}

function Coordinate({ axis, value, onChange }: { axis: 'X' | 'Y'; value: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText(current => current.trim() && Number(current) === value ? current : String(value));
  }, [value]);
  return <label className="flex items-center gap-1.5">
    <span aria-hidden="true" className="font-mono text-zinc-400">{axis}</span>
    <input type="number" step="any" value={text} aria-label={t('axis_of_the_bend', {axis})}
      className={inputStyle + ' min-w-0 font-mono'}
      onChange={e => {
        setText(e.target.value);
        if (Number.isFinite(e.target.valueAsNumber)) onChange(e.target.valueAsNumber);
      }}
      onBlur={() => setText(String(value))}/>
  </label>;
}

function GeneratorSettings({ project }: { project: TunnelProject }) {
  const s = project.settings;
  const difficulty = { relaxed: 'relaxed', race: 'time_trial', expert: 'expert' } as const satisfies Record<string, TextKey>;
  const length = { short: 'short', medium: 'medium', long: 'long' } as const satisfies Record<string, TextKey>;
  const direction = { winding: 'winding', up: 'uphill', down: 'downhill', across: 'across' } as const satisfies Record<string, TextKey>;
  const features = [
    [s.ramps, 'takeoff_ramps'], [s.spikes, 'floor_spikes'], [s.lowCeilings, 'low_ceilings'],
    [s.drops, 'drop_offs'], [s.ice, 'ice_sections'], [s.deadlyWalls, 'deadly_walls'],
    [s.floatingHazards, 'suspended_hazards'],
  ] as const satisfies ReadonlyArray<readonly [boolean, TextKey]>;
  const enabledFeatures = features.filter(([enabled]) => enabled).map(([, label]) => t(label));
  const rows = [
    [t('seed'), s.seed],
    [t('tunnel_path'), project.method === 'auto' ? t('automatic_route') : t('drawn_route')],
    ...(project.method === 'auto' ? [
      [t('route_length'), t(length[s.length])],
      [t('route_direction'), t(direction[s.direction])],
    ] : []),
    [t('climb_difficulty'), t(difficulty[s.difficulty])],
    [t('tunnel_width'), t('map_units', {n: s.clearance})],
    [t('rock_formation'), s.rockStyle === 'karst' ? t('natural_cave') : t('classic_walls')],
    [t('rock_palette'), t(TUNNEL_PALETTES[s.palette].label)],
    [t('rock_roughness'), s.roughness + '%'],
    [t('deadly_terrain'), s.deadly + '%'],
    [t('terrain_that_hurts'), s.hurt + '%'],
    [t('bounce_surfaces'), s.bounce + '%'],
  ];
  return <details className="rounded-md border border-zinc-800 px-2.5 py-2">
    <summary className="cursor-pointer font-medium text-zinc-300">{t('saved_generator_settings')}</summary>
    <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 text-xs">
      {rows.map(([label, value]) => <div className="contents" key={label}>
        <dt className="text-zinc-400">{label}</dt><dd className="text-right text-zinc-200">{value}</dd>
      </div>)}
    </dl>
    <p className="mt-2 text-[11px] text-zinc-400">
      <span className="block text-zinc-300">{t('terrain_features')}</span>
      {enabledFeatures.length ? enabledFeatures.join(', ') : t('no_additional_terrain_features')}
    </p>
    <p className="mt-2 text-[11px] text-zinc-400">{s.profile
      ? t('jumps_measured_on_of_your_maps', { n: s.profile.measuredMaps })
      : t('jumps_that_come_with_the_program')}</p>
  </details>;
}

export function TunnelProjectPanel(props: TunnelProjectPanelProps) {
  const { project, knotIndex, point, landingHeight, bounce, widthOffset, locked, preview, onSelectKnot, onChange } = props;
  const { knots } = project;
  const count = knots.length - 2;
  const original = knots[knotIndex], section = project.sections[knotIndex - 1];
  if (!original || !section || knotIndex < 1 || knotIndex > count) {
    return <p role="status" className="text-xs text-zinc-400">{t('choose_an_interior_bend_on_the_map')}</p>;
  }
  const widthChanged = widthOffset !== (section.widthOffset ?? 0);
  const pending = !props.comparing && (widthChanged || point.x !== original.x || point.y !== original.y ||
    section.landingHeight !== landingHeight || props.landingReach!==(section.landingReach ?? 0) || section.bounce !== bounce);
  const canApply = !locked && pending && preview?.ok === true;
  const errors = {
    manual: 'a_polygon_of_this_section_was_changed',
    clearance: widthChanged ? 'the_walls_would_fold_or_obstruct' : 'the_change_leaves_too_little_clearance',
    neighbour: 'this_would_cut_into_a_neighbouring',
    invalid: 'the_section_cannot_be_rebuilt',
    unchanged: 'this_change_leaves_the_section_geometry',
  } as const satisfies Record<string, TextKey>;
  const material = bounce === null ? 'original' : bounce === 0 ? 'normal' : 'bounce';

  return <section aria-label={t('edit_tunnel_section')} className="space-y-3 text-xs text-zinc-200">
    <h2 className="flex items-center gap-2 text-sm font-semibold text-cyan-200">
      <Spline size={16} aria-hidden="true"/>{t('edit_tunnel_section')}
    </h2>
    <SectionOverview knots={knots} knotIndex={knotIndex} point={point} pending={pending} onSelect={onSelectKnot}/>
    <div className="flex items-center gap-1.5">
      <button type="button" className={iconButton} aria-label={t('previous_tunnel_section')}
        disabled={pending || knotIndex === 1} onClick={() => onSelectKnot(knotIndex - 1)}><ChevronLeft size={14}/></button>
      <select aria-label={t('tunnel_section')} className={inputStyle + ' min-w-0 flex-1'} value={knotIndex}
        disabled={pending} onChange={e => onSelectKnot(Number(e.target.value))}>
        {knots.slice(1, -1).map((_, i) => <option key={i} value={i+1}>{t('section_of_total', {n:i+1, total:count})}</option>)}
      </select>
      <button type="button" className={iconButton} aria-label={t('next_tunnel_section')}
        disabled={pending || knotIndex === count} onClick={() => onSelectKnot(knotIndex + 1)}><ChevronRight size={14}/></button>
      {props.onFrame && <button type="button" className={iconButton} title={t('frame_selected_section')}
        aria-label={t('frame_selected_section')} onClick={props.onFrame}><Crosshair size={14}/></button>}
    </div>
    <div role="group" aria-label={t('section_tools')} className="grid grid-cols-2 gap-1 rounded-md bg-zinc-950 p-1">
      {([{label:'edit_section', compare:false}, {label:'compare_variants', compare:true}] satisfies { label: TextKey; compare: boolean }[]).map(({label, compare}) =>
        <button key={label} type="button" aria-pressed={props.comparing === compare} disabled={compare && pending}
          title={compare && pending ? t('apply_or_cancel_the_current_edit') : undefined}
          onClick={() => { if (props.comparing !== compare) props.onCompare(compare); }}
          className={'rounded px-2 py-2 font-medium disabled:opacity-40 ' +
            (props.comparing === compare ? 'bg-cyan-950 text-cyan-200' : 'text-zinc-400 hover:bg-zinc-800 hover:text-white')}>
          {t(label)}
        </button>)}
    </div>
    {props.comparing ? props.variants : <>
    <p className="leading-relaxed text-zinc-400">{t('drag_the_middle_point_on_the_map_its_two')}</p>
    <fieldset disabled={locked || props.repairing} className="space-y-3">
      <SectionWidth offset={widthOffset} onChange={value => onChange({ widthOffset: value })}/>
      <div className="grid grid-cols-2 gap-2">
        <Coordinate axis="X" value={point.x} onChange={x => onChange({ point: {x, y:point.y} })}/>
        <Coordinate axis="Y" value={point.y} onChange={y => onChange({ point: {x:point.x, y} })}/>
      </div>
      <label className="block space-y-1">
        <span className="flex justify-between gap-2"><span>{t('landing_height_offset')}</span>
          <output className="font-mono text-cyan-200">{landingHeight > 0 ? '+' : ''}{numberFormat.format(landingHeight)}</output></span>
        <input type="range" min={-30} max={30} step={1} value={landingHeight} aria-label={t('landing_height_offset')}
          onChange={e => onChange({landingHeight:e.target.valueAsNumber})} className="block w-full accent-cyan-400"/>
        <span className="block text-[11px] text-zinc-400">{t('a_number_above_zero_raises_the_landing')}</span>
      </label>
      <label className="block space-y-1.5">
        <span className="flex justify-between gap-2">{t('landing_edge_extension')}<output className="font-mono text-cyan-200">{props.landingReach ?? 0} u</output></span>
        <input type="range" min={0} max={24} step={1} value={props.landingReach ?? 0} aria-label={t('landing_edge_extension')}
          onChange={e=>onChange({landingReach:e.target.valueAsNumber})} className="block w-full accent-cyan-400"/>
      </label>
      <label className="block space-y-1.5">
        <span>{t('landing_material')}</span>
        <select className={inputStyle} value={material}
          onChange={e => onChange({bounce:e.target.value === 'original' ? null : e.target.value === 'normal' ? 0 : 1})}>
          <option value="original">{t('generated_material')}</option>
          <option value="normal">{t('normal_ground')}</option>
          <option value="bounce">{t('bouncy_ground')}</option>
        </select>
      </label>
      {bounce !== null && bounce > 0 && <label className="block space-y-1">
        <span className="flex justify-between gap-2"><span>{t('bounce_strength')}</span>
          <output className="font-mono text-cyan-200">{numberFormat.format(bounce)}×</output></span>
        <input type="range" min={0.1} max={4} step={0.1} aria-label={t('bounce_strength')} value={bounce}
          onChange={e => onChange({bounce:e.target.valueAsNumber})} className="block w-full accent-cyan-400"/>
      </label>}
    </fieldset>
    <GeneratorSettings project={project}/>
    <div aria-live="polite" className="space-y-1 text-xs">
      {locked && <p className="text-amber-200">{t('unlock_polygons_to_rebuild_this_section')}</p>}
      {widthChanged && preview?.ok && <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-zinc-300">
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-cyan-300"/>{t('new_open_space')}</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-amber-400"/>{t('new_solid_terrain')}</span>
      </div>}
      {pending && (preview?.ok ? <p className="text-cyan-200">{t('preview_changes_polygons', {n:preview.changedPolygons})}</p> :
        <p className="text-amber-200">{preview ? t(errors[preview.reason]) : t('preparing_section_preview')}</p>)}
    </div>
    <div className="sticky bottom-0 flex gap-2 bg-zinc-900 py-1">
      <button type="button" disabled={!pending} onClick={props.onCancel}
        className="rounded-md border border-zinc-700 px-2.5 py-2 hover:bg-zinc-800 disabled:opacity-40">{t('cancel')}</button>
      <button type="button" disabled={!canApply} onClick={props.onApply}
        className="flex-1 rounded-md bg-cyan-400 px-2 py-2 font-semibold text-zinc-950 hover:bg-cyan-300 disabled:bg-zinc-800 disabled:text-zinc-500">
        {t(props.repairing ? 'apply_repair' : 'rebuild_this_section')}
      </button>
    </div>
    </>}
  </section>;
}
