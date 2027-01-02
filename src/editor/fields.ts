/** The inputs of the panel: a value typed or chosen changes the picked item, or sets what the next one will get. */
import type { Landmark } from '../world/landmarks';
import type { Placed } from '../world/Models';
import { $, ed, items, round, bearing, type Poly, type Store } from './state';
import { STORE_KINDS } from './kinds';
import { commit } from './history';
import { refresh } from './panel';

const MIN_HEIGHT = 2, MAX_HEIGHT = 200; // metres; above 200 the game draws a glass tower instead

export function initFields() {
  const heightInput = $<HTMLInputElement>('height'), dirInput = $<HTMLInputElement>('dir');
  const rotInput = $<HTMLInputElement>('rot'), widthInput = $<HTMLInputElement>('width');
  const kindSelect = $<HTMLSelectElement>('kind'), faceSelect = $<HTMLSelectElement>('face');
  for (const [id, name] of STORE_KINDS) kindSelect.add(new Option(name, id));
  ed.newKind = kindSelect.value;

  heightInput.onchange = () => {
    const typed = Number(heightInput.value);
    if (heightInput.value && Number.isFinite(typed)) {
      ed.newHeight = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, round(typed)));
      if (ed.selected?.layer === 'building') {
        const before = items.building[ed.selected.index] as Poly;
        if (before.h !== ed.newHeight) return commit('building', ed.selected.index, before, { ...before, h: ed.newHeight });
      }
    }
    refresh();
  };

  /** Turn the picked landmark to the typed number of degrees, as one step to undo. */
  dirInput.addEventListener('change', () => {
    if (ed.selected?.layer !== 'landmark') return;
    const before = items.landmark[ed.selected.index] as Landmark, dir = bearing(Number(dirInput.value));
    if (dirInput.value && Number.isFinite(dir) && dir !== before.dir) commit('landmark', ed.selected.index, before, { ...before, dir });
    else refresh();
  });

  // the height of the picked ferris wheel, which sets how big the game builds it
  const wheelInput = $<HTMLInputElement>('wheel-height');
  wheelInput.addEventListener('change', () => {
    if (ed.selected?.layer !== 'landmark') return;
    const before = items.landmark[ed.selected.index] as Landmark;
    const height = Math.max(Number(wheelInput.min), Math.min(Number(wheelInput.max), round(Number(wheelInput.value))));
    if (wheelInput.value && Number.isFinite(height) && height !== (before.height ?? 112)) commit('landmark', ed.selected.index, before, { ...before, height });
    else refresh();
  });

  /** The direction and size of the selected model, or of the next one placed. */
  const reshape = (field: 'rot' | 'width', value: number) => {
    if (ed.selected?.layer === 'model') {
      const before = items.model[ed.selected.index] as Placed;
      if (before[field] !== value) return commit('model', ed.selected.index, before, { ...before, [field]: value });
    }
    refresh();
  };
  rotInput.onchange = () => {
    const typed = Number(rotInput.value);
    if (rotInput.value && Number.isFinite(typed)) ed.newRot = ((round(typed) % 360) + 360) % 360;
    reshape('rot', ed.newRot);
  };
  widthInput.onchange = () => {
    const typed = Number(widthInput.value);
    if (widthInput.value && Number.isFinite(typed)) ed.newWidth = Math.max(0.5, Math.min(300, round(typed)));
    reshape('width', ed.newWidth);
  };

  kindSelect.onchange = () => {
    const kind = kindSelect.value;
    kindSelect.blur();
    if (ed.mode !== 'select' || ed.selected?.layer !== 'store') {
      ed.newKind = kind;
      return refresh();
    }
    const before = items.store[ed.selected.index] as Store;
    // the branch name belonged to the old chain
    if (before.kind !== kind) commit('store', ed.selected.index, before, { ...before, kind, name: '' });
  };
  faceSelect.onchange = () => {
    const value = faceSelect.value;
    faceSelect.blur(); // or the shortcut keys would go to the list
    // turning a picked store leaves alone what the next one will get
    if (ed.mode === 'store') ed.newFace = value;
    if (ed.selected?.layer !== 'store') return;
    const before = items.store[ed.selected.index] as Store, { face, ...rest } = before;
    if (String(face ?? '') !== value) commit('store', ed.selected.index, before, value ? { ...rest, face: Number(value) } : rest);
  };
}
