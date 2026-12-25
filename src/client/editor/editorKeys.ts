import type { PropDrawOrderDirection } from './EditorDocument';
import type { SoldierPlaytestInput } from './soldierPlaytest';
import type { EditorToolId } from './types';

/** What has the focus: a field that takes text, a drop-down list, a slider… 'clicked' is a button that only kept the focus after the mouse. */
export type KeyTarget = 'page' | 'text' | 'list' | 'slider' | 'radio' | 'clicked' | 'control';

export interface EditorKey {
  key: string;
  code: string;
  /** Ctrl or Cmd */
  mod: boolean;
  shift: boolean;
  alt: boolean;
  target: KeyTarget;
}

export interface EditorKeyState {
  tool: EditorToolId;
  toolKeys: Readonly<Record<EditorToolId, string>>;
  /** A window in front owns the keyboard */
  modal: boolean;
  /** What the held mouse button does */
  drag: string | null;
  /** Points of the outline being drawn, and whether Enter may close it */
  outline: number;
  closable: boolean;
  prefab: boolean;
  /** A picture lies over the map and waits to become polygons */
  picture?: boolean;
  /** "Draw a part again" is open: what is shown may be a proposal and not the map */
  part?: boolean;
  selected: boolean;
  gridSize: number;
}

export type EditorKeyAction =
  | {
      do:
        | 'ignore' | 'pan' | 'palette' | 'save' | 'save-as' | 'panels' | 'shortcuts' | 'grid' | 'overlay' | 'frame-map' | 'frame-selection'
        | 'undo' | 'redo' | 'copy' | 'paste' | 'duplicate' | 'delete' | 'group' | 'ungroup' | 'select-all' | 'select-similar' | 'invert' | 'clear-selection'
        | 'cancel-drag' | 'cancel-tunnel' | 'remove-point' | 'close-outline' | 'drop-outline' | 'drop-prefab' | 'insert-picture' | 'drop-picture'
        | 'part-go' | 'part-leave' | 'part-freehand'
        | 'respawn' | 'leave-playtest';
    }
  | { do: 'walk'; part: keyof SoldierPlaytestInput }
  | { do: 'tool'; tool: EditorToolId }
  /** Shows a proposal by its number, 0 the map as it is */
  | { do: 'part-look'; at: number }
  | { do: 'order'; direction: PropDrawOrderDirection }
  | { do: 'nudge'; dx: number; dy: number }
  | { do: 'brush-radius' | 'light-radius'; by: number }
  | { do: 'scale' | 'scale-stamp'; factor: number }
  | { do: 'turn' | 'turn-stamp'; degrees: number };

type Did = EditorKeyAction['do'];

/** They change the map or a tool, so they rest while the soldier runs */
const EDITS = new Set<Did>([
  'delete', 'group', 'ungroup', 'order', 'nudge', 'scale', 'turn', 'scale-stamp', 'turn-stamp', 'brush-radius', 'light-radius', 'remove-point', 'close-outline',
]);
/**
 * All that works while the mouse button is held. A drag rebuilds the map from the copy taken when it started: any other
 * edit made during it would vanish or come back with the next movement.
 */
const BESIDE_DRAG = new Set<Did>(['cancel-drag', 'pan', 'save', 'save-as', 'panels', 'grid', 'overlay', 'frame-map', 'frame-selection']);

/** All that works while "Draw a part again" is open */
const BESIDE_PART = new Set<Did>(['part-look', 'part-go', 'part-leave', 'part-freehand', 'cancel-drag', 'pan', 'palette', 'save', 'save-as', 'panels', 'shortcuts', 'grid', 'overlay', 'frame-map', 'undo', 'redo']);

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const WALK: Record<string, keyof SoldierPlaytestInput> = {
  a: 'left', arrowleft: 'left', d: 'right', arrowright: 'right', w: 'jump', arrowup: 'jump', s: 'crouch', arrowdown: 'crouch', shift: 'jetpack',
};
const CTRL: Record<string, Did> = { d: 'duplicate', c: 'copy', v: 'paste', a: 'select-all', i: 'invert', y: 'redo', z: 'undo' };

export function keyTarget(target: EventTarget | null): KeyTarget {
  if (!(target instanceof HTMLElement)) return 'page';
  if (target instanceof HTMLInputElement) {
    if (target.type === 'range') return 'slider';
    if (target.type === 'radio') return 'radio';
    return ['checkbox', 'color', 'button', 'submit', 'reset', 'file', 'image'].includes(target.type) ? 'control' : 'text';
  }
  if (target.tagName === 'SELECT') return 'list';
  if (target.tagName === 'TEXTAREA' || target.isContentEditable) return 'text';
  const control = target.closest('button,summary,a[href],[role="button"]');
  if (!control) return 'page';
  return control.matches('button,summary,[role="button"]') && !control.matches(':focus-visible') ? 'clicked' : 'control';
}

/** Whether the focused control needs the key itself */
function controlKeeps({ key, code, mod, target }: EditorKey): boolean {
  if (key === 'Tab') return true;
  if (target === 'page') return false;
  if (key === 'Enter' || (code === 'Space' && target !== 'clicked')) return true;
  const arrow = key.startsWith('Arrow');
  if (target === 'slider') return arrow || ['Home', 'End', 'PageUp', 'PageDown'].includes(key);
  if (target === 'radio') return arrow;
  // A list looks for an entry by its letters and has no undo of its own
  if (target === 'list') return !mod && key !== 'Delete' && !/^F\d+$/.test(key);
  return target === 'text' && !(mod && ['k', 's'].includes(key.toLowerCase()));
}

/** The part of the soldier a key moves in the playtest */
export const walkPart = (e: Pick<EditorKey, 'key' | 'code'>) => (e.code === 'Space' ? 'jetpack' : WALK[e.key.toLowerCase()]);

function actionOf(e: EditorKey, state: EditorKeyState): EditorKeyAction | null {
  const key = e.key.toLowerCase();
  const plain = !e.mod && !e.alt;
  if (e.mod && key === 'k') return { do: 'palette' };
  if (e.mod && key === 's') return { do: e.shift ? 'save-as' : 'save' };
  if (key === 'f4' && plain && !e.shift) return { do: 'panels' };
  if (key === 'f2' && plain && !e.shift) return { do: 'overlay' };

  if (state.tool === 'playtest' && plain) {
    const part = walkPart(e);
    if (part) return { do: 'walk', part };
    if (key === 'r') return { do: 'respawn' };
    if (key === 'escape') return { do: 'leave-playtest' };
  }
  if (e.code === 'Space') return { do: state.tool === 'playtest' ? 'ignore' : 'pan' };

  if (e.mod) {
    if (e.shift && key === 'z') return { do: 'redo' };
    if (e.shift && key === 'a') return { do: 'select-similar' };
    if (key === 'g') return { do: e.shift ? 'ungroup' : 'group' };
    if (key in CTRL) return { do: CTRL[key] } as EditorKeyAction;
  } else {
    if (key === 'home') return { do: 'frame-map' };
    if (key === 'f' && e.shift && !e.alt) return { do: 'frame-selection' };
    if (key === '?' || key === 'f1') return { do: 'shortcuts' };
    // Page Up brings the selection forward, with Shift to the very front
    if (key === 'pageup') return { do: 'order', direction: e.shift ? 'front' : 'forward' };
    if (key === 'pagedown') return { do: 'order', direction: e.shift ? 'back' : 'backward' };
  }

  if (state.part) {
    if (key === 'enter' || key === 'escape') return { do: key === 'enter' ? 'part-go' : 'part-leave' };
    if (plain && /^\d$/.test(key)) return { do: 'part-look', at: Number(key) };
    if (plain && key === state.toolKeys.lasso.toLowerCase()) return { do: 'part-freehand' };
  }
  if (state.picture && ['enter', 'escape', 'delete', 'backspace'].includes(key)) return { do: key === 'enter' ? 'insert-picture' : 'drop-picture' };
  if (key === 'backspace' && state.outline) return { do: 'remove-point' };
  if (key === 'delete' || key === 'backspace') return { do: 'delete' };
  if (key === 'enter') return state.closable ? { do: 'close-outline' } : null;
  if (key === 'escape') {
    if (state.tool === 'climb_tunnel') return { do: 'cancel-tunnel' };
    return { do: state.outline ? 'drop-outline' : state.prefab ? 'drop-prefab' : 'clear-selection' };
  }

  if (plain && (key === '[' || key === ']')) {
    const larger = key === ']' ? 1 : -1;
    if (state.tool === 'color_brush') return { do: 'brush-radius', by: larger * (e.shift ? 24 : 8) };
    if (state.tool === 'light') return { do: 'light-radius', by: larger * (e.shift ? 40 : 16) };
    if (!state.selected && state.tool !== 'scenery') return { do: 'ignore' };
    return { do: state.selected ? 'scale' : 'scale-stamp', factor: larger > 0 ? 1.1 : 1 / 1.1 };
  }
  if (plain && (key === ';' || key === "'")) {
    if (!state.selected && state.tool !== 'scenery') return { do: 'ignore' };
    return { do: state.selected ? 'turn' : 'turn-stamp', degrees: key === "'" ? 15 : -15 };
  }
  if (e.key in ARROWS) {
    if (!state.selected) return null;
    const step = e.shift ? Math.max(8, state.gridSize || 16) : 1;
    const [x, y] = ARROWS[e.key];
    return { do: 'nudge', dx: x * step, dy: y * step };
  }
  if (!plain) return null;
  const tool = (Object.keys(state.toolKeys) as EditorToolId[]).find((id) => state.toolKeys[id].toLowerCase() === key);
  if (tool) return { do: 'tool', tool };
  return key === 'g' ? { do: 'grid' } : null;
}

/** What a key means in the editor; null leaves it to the browser and to the control that has the focus. */
export function resolveEditorKey(e: EditorKey, state: EditorKeyState): EditorKeyAction | null {
  // Ctrl+S must not open the browser's "Save page" over a window of the program either
  if (state.modal) return e.mod && e.key.toLowerCase() === 's' ? { do: 'ignore' } : null;
  if (controlKeeps(e)) return null;
  // Backspace only drops a shape that is being dragged out: anywhere else it deletes something
  if (state.drag && (e.key === 'Escape' || (e.key === 'Backspace' && state.drag === 'shape_drag'))) return { do: 'cancel-drag' };
  const action = actionOf(e, state);
  if (!action) return null;
  const rests = state.drag ? !BESIDE_DRAG.has(action.do) : state.part ? !BESIDE_PART.has(action.do) : state.tool === 'playtest' && EDITS.has(action.do);
  return rests ? { do: 'ignore' } : action;
}
