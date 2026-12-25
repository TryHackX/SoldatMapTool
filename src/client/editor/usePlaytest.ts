import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { PmsMapData } from '@shared/pmsParser';
import type { EditorDocument } from './EditorDocument';
import { createSoldierPlaytestState, stepSoldierPlaytest, type SoldierPlaytestInput, type SoldierPlaytestState } from './soldierPlaytest';
import type { EditorSpatialIndex } from './spatialIndex';

const NOTHING_HELD: SoldierPlaytestInput = { left: false, right: false, jump: false, crouch: false, jetpack: false };

/** The soldier one walks over the open map with */
export function usePlaytest(docRef: RefObject<EditorDocument | null>, map: PmsMapData | null, spatialIndex: EditorSpatialIndex | null, running: boolean) {
  const [playtest, setPlaytest] = useState<SoldierPlaytestState | null>(null);
  const [playtestTeam, setPlaytestTeam] = useState<1 | 2 | 3 | 4>(1);
  const [playtestCarryingFlag, setPlaytestCarryingFlag] = useState(false);
  const heldRef = useRef(NOTHING_HELD);
  const hold = useCallback((part: keyof SoldierPlaytestInput, held: boolean) => { heldRef.current = { ...heldRef.current, [part]: held }; }, []);
  const releaseKeys = useCallback(() => { heldRef.current = NOTHING_HELD; }, []);

  const spawn = useCallback(
    (customX?: number, customY?: number, teamOverride?: 1 | 2 | 3 | 4, flagOverride?: boolean) => {
      const doc = docRef.current;
      if (!doc) return;
      const curMap = doc.getSnapshot().map;
      const team = teamOverride ?? playtestTeam;
      const carryingFlag = flagOverride ?? playtestCarryingFlag;
      let sx = customX;
      let sy = customY;
      if (sx === undefined || sy === undefined) {
        const sp =
          curMap.spawnpoints.find((s) => s.active && s.team === team) ||
          curMap.spawnpoints.find((s) => s.active && s.team === 0) ||
          curMap.spawnpoints.find((s) => s.active && s.team <= 4);
        if (sp) {
          sx = sp.x;
          sy = sp.y;
        } else {
          sx = (curMap.polyBounds.left + curMap.polyBounds.right) * 0.5;
          sy = curMap.polyBounds.top - 24;
        }
      }
      setPlaytest(createSoldierPlaytestState(sx, sy, curMap, { team, carryingFlag }));
    },
    [playtestTeam, playtestCarryingFlag]
  );

  // The playtest: one step of the soldier per tick of the game, however often the screen draws
  useEffect(() => {
    if (!running || !playtest?.active || !map || !spatialIndex) return;
    let rafId = 0;
    let lastTime = performance.now();
    let accum = 0;
    const FIXED_DT = 1 / 60;

    const tick = (now: number) => {
      const elapsed = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;
      accum += elapsed;
      // Steps are counted here, not inside the state updater: React may run an updater twice (StrictMode)
      let steps = 0;
      while (accum >= FIXED_DT && steps < 4) {
        accum -= FIXED_DT;
        steps++;
      }
      if (accum > FIXED_DT) accum = 0; // after a stall, drop the backlog instead of fast-forwarding
      if (steps > 0) {
        const input = { ...heldRef.current };
        setPlaytest((prev) => {
          if (!prev || !prev.active) return prev;
          let cur = prev;
          for (let i = 0; i < steps; i++) {
            cur = stepSoldierPlaytest(cur, input, spatialIndex);
            // Auto-respawn if fallen far below the map or killed by deadly/lava polygon
            if (cur.y > map.polyBounds.bottom + 900 || cur.hazardState === 'deadly') {
              cur = createSoldierPlaytestState(cur.spawnX, cur.spawnY, map, {
                team: cur.team,
                carryingFlag: cur.carryingFlag,
              });
            }
          }
          return cur;
        });
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [running, Boolean(playtest?.active), map, spatialIndex]);

  return { playtest, setPlaytest, playtestTeam, setPlaytestTeam, playtestCarryingFlag, setPlaytestCarryingFlag, spawn, hold, releaseKeys };
}
