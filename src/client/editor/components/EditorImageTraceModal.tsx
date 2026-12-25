import React, { useEffect, useRef, useState } from 'react';
import { EditorAssetCatalogResponse } from '@shared/apiTypes';
import { ImageTraceMode, suggestTraceMode } from '@shared/imageTracer';
import { PmsMapData } from '@shared/pmsParser';
import { POLY_TYPES } from '@shared/soldatConstants';
import { Eraser, FileImage, Layers, Sparkles, Upload, X } from 'lucide-react';
import { polyTypeName, t, type TextKey } from '../../i18n';
import { useModalDismiss } from '../../utils/useModalDismiss';
import { loadSoldatAssetImage } from '../../renderer/assetLoader';
import { mapAssetSource } from '../../renderer/mapAssetSource';
import { hexToRgbOr, rgbToHex } from '../colorTools';
import { cornerOnMap, pictureSource, type PictureSource } from '../placedPicture';
import type { PlacedPictureTool } from '../usePlacedPicture';
import { NumberInput } from './EditorFields';
import { COARSEST, FINEST, TOO_MANY } from './PictureBar';

interface EditorImageTraceModalProps {
  open: boolean;
  onClose: () => void;
  map: PmsMapData;
  assetCatalog: EditorAssetCatalogResponse | null;
  preferClassicBmp: boolean;
  /** The picture on the map: the window chooses one, and has the settings that are not in the bar over the map */
  tool: PlacedPictureTool;
  /** Opens the window that takes the paper out of the picture */
  onClean: (picture: HTMLCanvasElement, name: string) => void;
}

export const EditorImageTraceModal: React.FC<EditorImageTraceModalProps> = ({
  open,
  onClose,
  map,
  assetCatalog,
  preferClassicBmp,
  tool: { picture, settings, traced, show, change, place, putIn },
  onClean,
}) => {
  const [sourceTab, setSourceTab] = useState<'upload' | 'scenery'>('upload');
  const [sceneryFilter, setSceneryFilter] = useState('');
  const [loadError, setLoadError] = useState('');
  /** Counts the pictures asked for: one that arrives after a later choice, or after the window was closed, is dropped. */
  const loadTurn = useRef(0);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const source = picture?.source;

  useEffect(() => {
    if (!open) loadTurn.current++;
    setLoadError('');
  }, [open]);

  const backdropProps = useModalDismiss(open, onClose);

  /** The picture goes to the map at once, where its size and place are judged. */
  const choose = (chosen: PictureSource, mode: ImageTraceMode) => {
    show(chosen, mode);
    onClose();
  };

  // Draw live preview of source image + traced CW triangle mesh
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);

    // Checkerboard dark backdrop
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = '#18181b';
    const tile = 16;
    for (let y = 0; y < ch; y += tile) {
      for (let x = 0; x < cw; x += tile) {
        if (((x / tile + y / tile) & 1) === 0) ctx.fillRect(x, y, tile, tile);
      }
    }

    if (!source) return;

    const pad = 20;
    const fit = Math.min(
      (cw - pad * 2) / Math.max(1, source.width),
      (ch - pad * 2) / Math.max(1, source.height)
    );
    const drawW = source.width * fit;
    const drawH = source.height * fit;
    const ox = (cw - drawW) * 0.5;
    const oy = (ch - drawH) * 0.5;

    ctx.save();
    ctx.globalAlpha = 0.42;
    ctx.drawImage(source.canvas, ox, oy, drawW, drawH);
    ctx.restore();

    if (traced) {
      // The picture as it lies in this window
      const corner = cornerOnMap({ source, set: true, x: cw / 2, y: ch / 2, width: drawW, height: drawH });
      for (const poly of traced.polygons) {
        const [v0, v1, v2] = poly.vertices.map(corner);
        const c = poly.vertices[0].color;
        ctx.fillStyle = `rgba(${c.r}, ${c.g}, ${c.b}, 0.55)`;
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.85)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(v0.x, v0.y);
        ctx.lineTo(v1.x, v1.y);
        ctx.lineTo(v2.x, v2.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
  }, [open, source, traced]);

  if (!open) return null;

  const handleFileUpload = (file: File | undefined) => {
    if (!file) return;
    const turn = ++loadTurn.current;
    setLoadError('');
    const failed = () => {
      if (turn === loadTurn.current) setLoadError(t('this_file_could_not_be_opened'));
    };
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const built = pictureSource(
        img,
        img.naturalWidth || img.width,
        img.naturalHeight || img.height,
        file.name
      );
      URL.revokeObjectURL(url);
      if (!built) return failed();
      if (turn !== loadTurn.current) return;
      choose(built, suggestTraceMode(built.traceRgba, built.traceWidth, built.traceHeight));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      failed();
    };
    img.src = url;
  };

  const handlePickScenerySprite = async (name: string) => {
    const turn = ++loadTurn.current;
    setLoadError('');
    const loaded = await loadSoldatAssetImage('scenery-gfx', name, true, preferClassicBmp, true, mapAssetSource(map));
    if (turn !== loadTurn.current) return;
    const built = loaded?.canvas && pictureSource(loaded.canvas, loaded.width, loaded.height, name);
    if (!built) {
      setLoadError(t('this_scenery_picture_could_not_be_loaded', { name }));
      return;
    }
    choose(built, 'alpha');
  };

  const filteredSceneries = (assetCatalog?.sceneries ?? [])
    .filter((s) => !sceneryFilter.trim() || s.name.toLowerCase().includes(sceneryFilter.trim().toLowerCase()))
    .slice(0, 60);

  return (
    <div {...backdropProps} aria-label={t('image_to_polygons')} className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-4xl bg-zinc-900 border border-zinc-700/80 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="h-11 px-4 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/70 shrink-0">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-zinc-100">
            <Sparkles className="w-4 h-4 text-emerald-400" />
            {t('image_to_polygons')}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('close')}
            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 p-4 overflow-y-auto text-xs">
          {/* Left: Source Picker + Live Mesh Preview */}
          <div className="md:col-span-7 flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-1 bg-zinc-950 p-1 rounded-lg border border-zinc-800">
              <button
                type="button"
                aria-pressed={sourceTab === 'upload'}
                onClick={() => setSourceTab('upload')}
                className={`py-1.5 px-2 rounded text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                  sourceTab === 'upload'
                    ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                {t('choose_a_picture_from_the_disk')}
              </button>
              <button
                type="button"
                aria-pressed={sourceTab === 'scenery'}
                onClick={() => setSourceTab('scenery')}
                className={`py-1.5 px-2 rounded text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                  sourceTab === 'scenery'
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <FileImage className="w-3.5 h-3.5" />
                {t('pick_a_scenery')}
              </button>
            </div>

            {sourceTab === 'upload' ? (
              <label className="relative focus-within:ring-1 focus-within:ring-emerald-400 border border-dashed border-zinc-700 hover:border-emerald-500/60 bg-zinc-950/60 rounded-lg p-3 flex items-center justify-between gap-3 cursor-pointer transition">
                <div className="space-y-0.5">
                  <div className="text-zinc-200 font-semibold">
                    {source ? source.name : t('choose_a_png_bmp_jpg_or_svg_picture')}
                  </div>
                  <div className="text-[11px] text-zinc-500">
                    {t('transparent_pngs_soldat_pictures')}
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded bg-zinc-800 text-zinc-200 text-[11px] font-semibold shrink-0">
                  {t('browse')}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    handleFileUpload(e.target.files?.[0]);
                    // The same file can be chosen again after it was changed on the disk
                    e.target.value = '';
                  }}
                  className="sr-only"
                />
              </label>
            ) : (
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-2 space-y-2">
                <input
                  type="text"
                  value={sceneryFilter}
                  onChange={(e) => setSceneryFilter(e.target.value)}
                  placeholder={t('search_in_scenery_gfx')}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-[11px] text-zinc-100"
                />
                <div className="max-h-24 overflow-y-auto flex flex-wrap gap-1">
                  {filteredSceneries.map((sc) => (
                    <button
                      key={sc.name}
                      type="button"
                      aria-pressed={source?.name === sc.name}
                      onClick={() => void handlePickScenerySprite(sc.name)}
                      className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer ${
                        source?.name === sc.name
                          ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200'
                          : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                      }`}
                    >
                      {sc.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {source && (
              <button type="button" onClick={() => onClean(source.canvas, source.name)} title={t('a_cleaned_picture_gives_better_polygons')}
                className="flex cursor-pointer items-center gap-1.5 self-start rounded border border-zinc-700 px-2.5 py-1 text-zinc-200 hover:bg-zinc-800">
                <Eraser className="h-3.5 w-3.5" />{t('remove_the_paper_turn_or_cut_the_picture')}
              </button>
            )}

            {loadError && <p role="alert" className="text-amber-200">{loadError}</p>}

            <div className="relative rounded-lg overflow-hidden border border-zinc-800 bg-zinc-950">
              <canvas ref={previewCanvasRef} width={520} height={310} className="w-full h-[270px] block" />
              {source ? (
                <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between px-2.5 py-1 rounded bg-zinc-950/85 border border-zinc-800 text-[11px]">
                  <span className="text-zinc-300 font-mono truncate">
                    {source.name} ({source.width}×{source.height}px)
                  </span>
                  <span role="status" className={traced?.tooMany ? 'text-amber-200' : 'text-emerald-300 font-semibold shrink-0'}>
                    {traced && t(traced.tooMany ? TOO_MANY : traced.islandsFound > traced.islandCount
                      ? 'tris_triangles_islands_of_found_shapes'
                      : 'tris_triangles_islands_shapes', {
                      tris: traced.polygons.length,
                      islands: traced.islandCount,
                      found: traced.islandsFound,
                    })}
                  </span>
                </div>
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-zinc-500 text-xs pointer-events-none">
                  {t('choose_a_picture_or_a_scenery_above')}
                </div>
              )}
            </div>
          </div>

          {/* Right: Vectorizer Parameters */}
          <div className="md:col-span-5 space-y-3">
            <label className="space-y-1 block">
              <span className="text-zinc-400 text-[11px] font-semibold">{t('detection_mode')}</span>
              <select
                value={settings.mode}
                onChange={(e) => change({ mode: e.target.value as ImageTraceMode })}
                className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100"
              >
                <option value="alpha">{t('transparency_silhouette_png_and_00ff00')}</option>
                <option value="luminance_dark">{t('dark_ink_or_sketch_on_a_light_background')}</option>
                <option value="luminance_light">{t('bright_shape_on_a_dark_background')}</option>
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1 block">
                <div className="flex justify-between text-[11px]">
                  <span className="text-zinc-400">{t('threshold')}</span>
                  <span className="font-mono text-zinc-200">{settings.threshold}</span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={250}
                  value={settings.threshold}
                  onChange={(e) => change({ threshold: Number(e.target.value) })}
                  className="w-full accent-emerald-500"
                />
              </label>

              <label className="space-y-1 block">
                <div className="flex justify-between text-[11px]">
                  <span className="text-zinc-400">{t('simplification')}</span>
                  <span className="font-mono text-zinc-200">{settings.coarseness.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  min={FINEST}
                  max={COARSEST}
                  step={0.1}
                  value={settings.coarseness}
                  onChange={(e) => change({ coarseness: Number(e.target.value) })}
                  className="w-full accent-emerald-500"
                />
              </label>

              <label className="space-y-1 block">
                <div className="flex justify-between text-[11px]">
                  <span className="text-zinc-400">{t('corner_smoothing')}</span>
                  <span className="font-mono text-zinc-200">{settings.smoothPasses}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={1}
                  value={settings.smoothPasses}
                  onChange={(e) => change({ smoothPasses: Number(e.target.value) })}
                  className="w-full accent-emerald-500"
                />
              </label>

              <label className="space-y-1 block">
                <div className="flex justify-between text-[11px]">
                  <span className="text-zinc-400">{t('ignore_small_spots')}</span>
                  <span className="font-mono text-zinc-200">{settings.minIslandPixels}</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={120}
                  step={2}
                  value={settings.minIslandPixels}
                  onChange={(e) => change({ minIslandPixels: Number(e.target.value) })}
                  className="w-full accent-emerald-500"
                />
              </label>
            </div>

            {picture && (
              <div className="grid grid-cols-4 gap-2 pt-1 border-t border-zinc-800">
                {([['width_2', 'width'], ['height_2', 'height'], ['centre_x', 'x'], ['centre_y', 'y']] as const satisfies ReadonlyArray<readonly [TextKey, string]>).map(([label, side]) => (
                  <label key={side} className="space-y-0.5 block">
                    <span className="text-[10px] text-zinc-400">{t(label)}</span>
                    <NumberInput
                      {...(side === 'width' || side === 'height' ? { min: 8 } : {})}
                      value={Math.round(picture[side])}
                      onChange={(e) => place({ [side]: Number(e.target.value) })}
                      className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100"
                    />
                  </label>
                ))}
              </div>
            )}

            <label className="space-y-1 block">
              <span className="text-zinc-400 text-[11px]">{t('polygon_type_2')}</span>
              <select
                value={settings.polyType}
                onChange={(e) => change({ polyType: Number(e.target.value) })}
                className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100"
              >
                {Object.values(POLY_TYPES).map((pt) => (
                  <option key={pt.id} value={pt.id}>
                    {pt.id}: {polyTypeName(pt)}
                  </option>
                ))}
              </select>
            </label>

            <div className="flex items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.pictureColors}
                  onChange={(e) => change({ pictureColors: e.target.checked })}
                  className="accent-emerald-500"
                />
                <span>{t('colours_of_the_picture')}</span>
              </label>
              {!settings.pictureColors && (
                <input
                  type="color"
                  title={t('colour')}
                  value={rgbToHex(settings.color)}
                  onChange={(e) => change({ color: hexToRgbOr(e.target.value, settings.color) })}
                  className="w-7 h-6 rounded bg-transparent cursor-pointer"
                />
              )}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-4 py-3 border-t border-zinc-800 bg-zinc-950/80 flex flex-wrap items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs cursor-pointer"
          >
            {picture ? t('back_to_the_map') : t('cancel')}
          </button>
          {picture && (
            <button
              type="button"
              disabled={!traced?.polygons.length}
              onClick={() => { if (putIn()) onClose(); }}
              className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5" />
              {t('insert_polygons', { count: traced?.polygons.length ?? 0 })}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
