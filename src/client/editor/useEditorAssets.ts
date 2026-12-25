import { useCallback, useEffect, useState, type SetStateAction } from 'react';
import type { EditorAssetCatalogResponse } from '@shared/apiTypes';
import { t, tp } from '../i18n';
import { loadSoldatAssetImage } from '../renderer/assetLoader';
import { mapAssetSource } from '../renderer/mapAssetSource';
import { emptySelection } from './EditorDocument';
import { replacePropsScenery } from './sceneryOps';
import type { EditorPlacementDefaults } from './types';
import type { EditorCore } from './useEditorCore';

const RECENT_SCENERIES_KEY = 'soldat-map-studio.editor.recentSceneries.v1';

function readRecentSceneries(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(RECENT_SCENERIES_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}

/** Last stamped sceneries first (shown as a quick-pick row in the asset browser) */
function rememberRecentScenery(filename: string): string[] {
  const lower = filename.toLowerCase();
  const next = [filename, ...readRecentSceneries().filter((f) => f.toLowerCase() !== lower)].slice(0, 12);
  try {
    window.localStorage.setItem(RECENT_SCENERIES_KEY, JSON.stringify(next));
  } catch {
    // Convenience only
  }
  return next;
}

function isSolid(rgba: Uint8ClampedArray): boolean {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 255) return false;
  return true;
}

/** The pictures the open map can use: the catalogue, the sizes of its texture and of the stamp, and what was stamped last */
export function useEditorAssets({ docRef, snapshot, setSnapshot, layers, notify, changeable, commitMutation }: EditorCore, sceneryFilename: string,
  setPlacement: (next: SetStateAction<EditorPlacementDefaults>) => void) {
  const map = snapshot?.map ?? null;
  const assetSource = map ? mapAssetSource(map) : undefined;
  const [assetCatalog, setAssetCatalog] = useState<EditorAssetCatalogResponse | null>(null);
  const [assetsFailed, setAssetsFailed] = useState(false);
  const [texDims, setTexDims] = useState<{ w: number; h: number }>({ w: 128, h: 128 });
  // Whether the texture is known to be without see-through places
  const [solidTexture, setSolidTexture] = useState(false);
  // The size of the stamp's picture; `name` is empty until it is known
  const [sceneryPreviewDims, setSceneryPreviewDims] = useState({ name: '', w: 64, h: 64 });
  const [recentSceneries, setRecentSceneries] = useState<string[]>(() => readRecentSceneries());

  // Track main texture pixel dimensions for accurate world-aligned UV generation
  useEffect(() => {
    const tex = map?.texture || 'default.bmp';
    if (!map) return;
    let cancelled = false;
    setTexDims({ w: 128, h: 128 });
    setSolidTexture(false);
    void loadSoldatAssetImage('textures', tex, false, layers.preferClassicBmp, false, assetSource).then((img) => {
      if (cancelled) return;
      if (img && img.width > 0 && img.height > 0) setTexDims({ w: img.width, h: img.height });
      setSolidTexture(!img || isSolid(img.premultipliedData));
    });
    return () => {
      cancelled = true;
    };
  }, [map?.texture, Boolean(map), layers.preferClassicBmp, assetSource?.key, assetSource?.mapId]);

  const measureScenery = useCallback(
    async (name: string) => {
      const img = await loadSoldatAssetImage('scenery-gfx', name, true, layers.preferClassicBmp, false, assetSource);
      return { name, w: img?.width || 64, h: img?.height || 64 };
    },
    [layers.preferClassicBmp, assetSource?.key, assetSource?.mapId]
  );

  // Track active placement scenery dimensions for accurate prop placement & ghost preview
  useEffect(() => {
    if (!sceneryFilename) return;
    let cancelled = false;
    setSceneryPreviewDims({ name: '', w: 64, h: 64 });
    void measureScenery(sceneryFilename).then((dims) => {
      if (!cancelled) setSceneryPreviewDims(dims);
    });
    return () => {
      cancelled = true;
    };
  }, [sceneryFilename, measureScenery]);

  // Load editor asset catalog when entering editor mode
  const refreshAssetCatalog = useCallback(async () => {
    const doc = docRef.current;
    if (!doc) return;
    setAssetsFailed(false);
    try {
      const source = mapAssetSource(doc.getSnapshot().map);
      const res = await fetch('/api/editor/assets' + (source ? '?mapId=' + encodeURIComponent(source.mapId) : ''));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = (await res.json()) as EditorAssetCatalogResponse;
      if (docRef.current !== doc) return;
      setAssetCatalog(data);
      setPlacement((prev) => {
        if (prev.sceneryFilename || data.sceneries.length === 0) return prev;
        return { ...prev, sceneryFilename: data.sceneries[0].name };
      });
    } catch {
      if (docRef.current === doc) setAssetsFailed(true);
    }
  }, []);

  const removeUnusedScenery = useCallback(() => {
    const doc=docRef.current;
    if(!doc)return;
    try {
      const {snapshot:next,removedCount}=doc.removeUnusedScenery();
      if(!removedCount){notify('info',t('Every scenery entry is in use.'));return;}
      setSnapshot(next);
      notify('success',t('Unused scenery entries removed: {n}. Undo with Ctrl+Z.',{n:removedCount}));
    } catch {
      notify('error',t('One scenery on the map has a wrong picture number. Choose its picture again first.'));
    }
  },[notify]);

  // Asset browser: swap the image of the selected sceneries (positions, sizes and colours stay)
  const replaceSelectedScenery = useCallback(
    (filename: string) => {
      const doc = docRef.current;
      if (!doc) return;
      const st = doc.getSnapshot();
      const chosen = changeable({ ...emptySelection(), props: st.selection.props });
      if (!chosen) return;
      const next = replacePropsScenery(st.map, chosen.props, filename);
      if (next === st.map) return;
      if (!commitMutation('Change scenery image', next)) return;
      notify('success', tp(chosen.props.length, 'Changed the image of {count} scenery', 'Changed the image of {count} sceneries'));
    },
    [notify, changeable, commitMutation]
  );

  const rememberStamped = useCallback((filename: string) => setRecentSceneries(rememberRecentScenery(filename)), []);

  return {
    assetCatalog, setAssetCatalog, assetsFailed, refreshAssetCatalog, texDims, solidTexture, sceneryPreviewDims, measureScenery,
    recentSceneries, rememberStamped,
    removeUnusedScenery, replaceSelectedScenery,
  };
}
