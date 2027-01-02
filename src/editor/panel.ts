/** The column on the left: what it shows of the mode and of the picked item. */
import type { Landmark } from '../world/landmarks';
import type { Placed } from '../world/Models';
import { $, canvas, ed, items, undoStack, redoStack, dirty, type Mode, type Poly, type Store } from './state';
import { KINDS } from './kinds';
import { draw } from './draw';

const input = (id: string) => $<HTMLInputElement>(id);
const button = (id: string) => $<HTMLButtonElement>(id);

export function status(text: string, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('err', error);
}
export const showCursor = () => (canvas.style.cursor = ed.mode === 'pan' || ed.spaceHeld ? 'grab' : '');

/** Bring the panel and the map up to date after a change. */
export function refresh() {
  const selected = ed.selected, mode = ed.mode;
  button('save').disabled = !ed.loaded || !dirty();
  button('shoot').disabled = !ed.loaded;
  button('undo').disabled = !undoStack.length;
  button('redo').disabled = !redoStack.length;
  button('remove').disabled = !selected || !KINDS[selected.layer].removable;
  for (const b of document.querySelectorAll<HTMLButtonElement>('button[data-mode]')) b.classList.toggle('on', b.dataset.mode === mode);
  $('info').textContent = selected ? KINDS[selected.layer].info(items[selected.layer][selected.index]) : 'なし';
  const picked = <T>(layer: string) => (selected?.layer === layer ? (items[selected.layer][selected.index] as T) : null);
  // the height field edits the selected building, or sets what the next one will get
  const building = picked<Poly>('building');
  $('height-row').hidden = !building && mode !== 'building';
  input('height').value = String(building ? building.h : ed.newHeight);
  // the ringed store: picked in select mode, or the one just placed
  const store = picked<Store>('store');
  // a filling station has no frontage to turn
  const station = (store && mode === 'select' ? store.kind : ed.newKind) === 'gs';
  $('face-row').hidden = station || (!store && mode !== 'store');
  // while placing, the kind list stays on what the next store will be
  $<HTMLSelectElement>('kind').value = store && mode === 'select' ? store.kind : ed.newKind;
  $<HTMLSelectElement>('face').value = store ? String(store.face ?? '') : ed.newFace;
  const landmark = picked<Landmark>('landmark');
  $('dir-row').hidden = !landmark;
  if (landmark) {
    input('dir').value = String(landmark.dir);
    input('wheel-height').value = String(landmark.height ?? 112); // unknown: drawn as big as Minato Mirai's
  }
  const model = picked<Placed>('model');
  $('model-row').hidden = !model && mode !== 'model';
  input('rot').value = String(model ? model.rot ?? 0 : ed.newRot);
  input('width').value = String(model ? model.width : ed.newWidth);
  document.title = (dirty() ? '● ' : '') + 'マップエディタ';
  showCursor();
  draw();
}

export function setMode(m: Mode) {
  ed.mode = m;
  ed.draft = [];
  ed.link = [];
  if (m !== 'select') ed.selected = null;
  refresh();
}
