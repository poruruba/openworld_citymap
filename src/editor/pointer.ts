/** What the mouse does on the map. */
import type { Landmark } from '../world/landmarks';
import type { Placed } from '../world/Models';
import { $, canvas, ed, items, show, view, mouse, toWorld, round, clone, type Item, type Picked, type Poly, type Road, type Store } from './state';
import { KINDS, pick, vertexAt, withCorner } from './kinds';
import { roadAt, joinAt } from './roadQuery';
import { cut, detach, finishLink, paint, setKind, setLanes } from './roadEdit';
import { commit, record, finishDraft } from './history';
import { refresh, status } from './panel';
import { openModels } from './models';
import { draw } from './draw';

type Drag =
  | { kind: 'pan'; sx: number; sy: number }
  | (Picked & { kind: 'move' | 'vertex' | 'turn'; before: Item; x: number; z: number; vertex: number; moved: boolean });
let drag: Drag | null = null;
let laning = false; // lane count being dragged onto roads
// a drag in the elevated mode: the value it gives, and the kind of road it keeps to, so that footpaths crossing a road are left alone
let painting: { up: number; car: boolean } | null = null;
let retyping: { car: boolean } | null = null; // the same for a drag changing the kind of road

const pan = (e: PointerEvent) => {
  drag = { kind: 'pan', sx: e.clientX, sy: e.clientY };
};
/** Start moving, reshaping or turning a picked item. */
const grab = (kind: 'move' | 'vertex' | 'turn', { layer, index }: Picked, x: number, z: number, vertex = -1) => {
  drag = { kind, layer, index, before: clone(items[layer][index]), x, z, vertex, moved: false };
};

/** A press of the left button in each mode that has its own way of handling it. */
const PRESS: Partial<Record<typeof ed.mode, (e: PointerEvent, x: number, z: number) => void>> = {
  building: pressDrawing,
  green: pressDrawing,
  water: pressDrawing,
  bare: pressDrawing,
  road(e, x, z) {
    const k = roadAt(x, z);
    if (k < 0) return pan(e);
    const r = items.road[k] as Road;
    painting = { up: r.up ? 0 : 1, car: r.car };
    paint(k, painting.up);
  },
  type(e, x, z) {
    const k = show.roads ? roadAt(x, z) : -1;
    if (k < 0) return pan(e);
    const r = items.road[k] as Road;
    if (r.raw[0] === 7) return status('高速道路の種類は変えられません。');
    retyping = { car: r.car };
    setKind(k);
    status('道の種類を変えました。');
  },
  lanes(e, x, z) {
    const k = show.roads ? roadAt(x, z, true) : -1;
    if (k < 0) return pan(e);
    laning = true;
    setLanes(k);
    const r = items.road[k] as Road;
    status(`車線を指定しました。\n${r.raw[4] ? '一方通行（この向きの車線数）' : '両方向（片側ずつの車線数）'} ・ 幅 ${r.w.toFixed(1)}m`);
  },
  join(e, x, z) {
    const hit = show.roads ? joinAt(x, z) : null;
    if (!ed.link.length) {
      if (!hit) pan(e);
      else {
        ed.link = [hit.x, hit.z];
        ed.linkFrom = items.road[hit.k] as Road;
        status(`${ed.linkFrom.car ? '車道' : '歩道'}から始めます。次の点をクリックします。\n道の上をクリックすると繋がって完成です。`);
      }
    } else if (hit) {
      ed.link.push(hit.x, hit.z);
      finishLink();
    } else ed.link.push(x, z); // a bend on the way
    draw();
  },
  erase(e, x, z) {
    const k = show.roads ? roadAt(x, z) : -1;
    if (k < 0) return pan(e);
    commit('road', k, items.road[k], null);
    status('道を消しました。');
  },
  detach(e, x, z) {
    if (!show.roads || roadAt(x, z) < 0) pan(e);
    else detach(x, z);
  },
  cut(e, x, z) {
    const k = show.roads ? roadAt(x, z) : -1;
    if (k < 0) pan(e);
    else cut(k, x, z);
  },
};

function pressDrawing(_: PointerEvent, x: number, z: number) {
  const draft = ed.draft;
  if (draft.length >= 6 && Math.hypot(draft[0] - x, draft[1] - z) < 9 / view.scale) return finishDraft();
  // the second press of a double click lands on the same spot
  if (!draft.length || Math.hypot(draft.at(-2)! - x, draft.at(-1)! - z) > 3 / view.scale) draft.push(x, z);
  draw();
}

/** A press in the select, store and model modes: turn by the handle, put something down, or take hold of an item. */
function pressOnItems(e: PointerEvent, x: number, z: number) {
  const selected = ed.selected;
  // the handle is looked for first: beside a model, a click would put another down
  if ((ed.mode === 'select' || ed.mode === 'model') && selected) {
    const handle = KINDS[selected.layer].handle?.(items[selected.layer][selected.index]);
    if (handle && Math.hypot(handle[0] - x, handle[1] - z) < 10 / view.scale) return grab('turn', selected, x, z);
  }
  if (ed.mode === 'store') {
    const kind = $<HTMLSelectElement>('kind').value;
    return commit('store', items.store.length, null, { kind, x: round(x), z: round(z), name: '', ...(ed.newFace ? { face: Number(ed.newFace) } : {}) });
  }
  if (ed.mode === 'model' && pick(x, z)?.layer !== 'model') {
    if (!ed.placing) return openModels();
    return commit('model', items.model.length, null, { file: ed.placing, x: round(x), z: round(z), rot: ed.newRot, width: ed.newWidth });
  }
  const v = vertexAt(x, z);
  const hit = v >= 0 ? ed.selected : pick(x, z);
  ed.selected = hit;
  if (!hit) pan(e);
  else grab(v >= 0 ? 'vertex' : 'move', hit, x, z, v);
  refresh();
}

function down(e: PointerEvent) {
  if (!ed.loaded) return;
  // take in a height still being typed before the click changes the selection
  (document.activeElement as HTMLElement | null)?.blur();
  const [x, z] = toWorld(e.offsetX, e.offsetY);
  canvas.setPointerCapture(e.pointerId);
  if (ed.mode === 'pan' || ed.spaceHeld) return pan(e);
  if (e.button === 2 && vertexAt(x, z) >= 0 && ed.selected) {
    const { layer, index } = ed.selected, before = items[layer][index] as Poly, v = vertexAt(x, z);
    if (before.pts.length > 6) commit(layer, index, before, { ...before, pts: before.pts.filter((_, i) => i !== v && i !== v + 1) });
    return;
  }
  if (e.button !== 0) return pan(e);
  (PRESS[ed.mode] ?? pressOnItems)(e, x, z);
}

function move(e: PointerEvent) {
  [mouse.x, mouse.z] = toWorld(e.offsetX, e.offsetY);
  if (laning) {
    const k = roadAt(mouse.x, mouse.z, true);
    if (k >= 0) setLanes(k);
    return;
  }
  if (retyping) {
    const k = roadAt(mouse.x, mouse.z, retyping.car);
    if (k >= 0) setKind(k);
    return;
  }
  if (painting) {
    const k = roadAt(mouse.x, mouse.z, painting.car);
    if (k >= 0) paint(k, painting.up);
    return;
  }
  if (drag?.kind === 'pan') {
    view.x -= (e.clientX - drag.sx) / view.scale;
    view.z -= (e.clientY - drag.sy) / view.scale;
    drag.sx = e.clientX;
    drag.sy = e.clientY;
  } else if (drag) {
    const dx = mouse.x - drag.x, dz = mouse.z - drag.z;
    // a click with a shaky hand must not nudge the shape
    if (!drag.moved && Math.hypot(dx, dz) * view.scale < 3) return;
    drag.moved = true;
    const it = items[drag.layer][drag.index];
    if (drag.kind === 'turn') KINDS[drag.layer].turnTo!(it, mouse.x, mouse.z);
    else if (!KINDS[drag.layer].polygon) {
      const s = it as Store | Placed | Landmark, b = drag.before as Store | Placed | Landmark;
      s.x = round(b.x + dx);
      s.z = round(b.z + dz);
    } else {
      const p = (it as Poly).pts, b = (drag.before as Poly).pts;
      for (let i = 0; i < p.length; i += 2) {
        if (drag.kind === 'vertex' && i !== drag.vertex) continue;
        p[i] = round(b[i] + dx);
        p[i + 1] = round(b[i + 1] + dz);
      }
    }
  }
  const mode = ed.mode;
  if (drag || ed.draft.length || mode === 'cut' || mode === 'erase' || mode === 'join' || mode === 'detach') draw();
}

function up() {
  painting = null;
  retyping = null;
  laning = false;
  if (drag && drag.kind !== 'pan' && drag.moved) record(drag.layer, drag.index, drag.before);
  drag = null;
}

/** A double click on an edge of the picked outline adds a corner. */
function addCorner(e: MouseEvent) {
  if (ed.mode !== 'select' || !ed.selected || !KINDS[ed.selected.layer].polygon) return;
  const [x, z] = toWorld(e.offsetX, e.offsetY);
  const { layer, index } = ed.selected, before = items[layer][index] as Poly;
  const pts = withCorner(before.pts, x, z, [round(x), round(z)]);
  if (pts) commit(layer, index, before, { ...before, pts });
}

function zoom(e: WheelEvent) {
  e.preventDefault();
  const [x, z] = toWorld(e.offsetX, e.offsetY);
  view.scale = Math.max(0.2, Math.min(30, view.scale * Math.exp(-e.deltaY * 0.0015)));
  // keep the point under the pointer where it is
  view.x = x - (e.offsetX - canvas.clientWidth / 2) / view.scale;
  view.z = z - (e.offsetY - canvas.clientHeight / 2) / view.scale;
  draw();
}

export function initPointer() {
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('dblclick', addCorner);
  canvas.addEventListener('wheel', zoom, { passive: false });
}
