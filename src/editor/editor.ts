/**
 * Top-down map editor (editor.html). It edits buildings, green areas, water, bare ground, stores, roads, placed
 * models and landmarks of public/maps/<id>/; the terrain is left alone. Saving goes through the dev server.
 *
 * This file only puts the parts together:
 *   state     what the parts share
 *   kinds     how the kinds of thing differ, and picking
 *   history   changes and undo
 *   roadQuery / roadEdit   the roads
 *   draw      the map on the canvas
 *   panel / fields         the column on the left
 *   pointer / keyboard     input
 *   models    models made outside
 *   photo     写真で見る
 *   file      load and save
 */
import { CELL_NAME, cellUrl } from '../world/cells';
import { openJapanPicker } from '../ui/japanPicker';
import { savedMaps } from '../world/saved';
import { $, ed, items, show, dirty, type Mode } from './state';
import { KINDS } from './kinds';
import { redo, removeSelected, undo } from './history';
import { refresh, setMode, status } from './panel';
import { initFields } from './fields';
import { initPointer } from './pointer';
import { initKeyboard } from './keyboard';
import { initModels, openModels } from './models';
import { initPhoto } from './photo';
import { load, save } from './file';
import { initTransfer } from './transfer';
import { initPlateau } from './plateau';
import { initUpdate } from './update';
import { draw } from './draw';

// with no map at all, the game's first screen is where one is got
savedMaps().then((maps) => maps.length || location.replace('./'));

// choosing another map is another page load, so unsaved changes get the usual warning
$('japan').textContent = `マップ選択（今: ${CELL_NAME}）`;
$('japan').onclick = () => openJapanPicker((p) => (location.href = cellUrl(p.id, p.name)));

initFields();
initPointer();
initKeyboard();
initModels();
initPhoto();
initTransfer();
initPlateau();
initUpdate();

for (const b of document.querySelectorAll<HTMLButtonElement>('button[data-mode]')) b.onclick = () => (b.dataset.mode === 'model' ? openModels() : setMode(b.dataset.mode as Mode));
for (const c of document.querySelectorAll<HTMLInputElement>('[data-layer]'))
  c.onchange = () => {
    show[c.dataset.layer as keyof typeof show] = c.checked;
    if (ed.selected && !KINDS[ed.selected.layer].shown()) ed.selected = null;
    refresh();
  };
$('undo').onclick = undo;
$('redo').onclick = redo;
$('remove').onclick = removeSelected;
$('save').onclick = () => save();
window.addEventListener('beforeunload', (e) => {
  if (dirty()) e.preventDefault();
});
window.addEventListener('resize', draw);

refresh();
load().catch((err) => status(String(err.message ?? err), true));
