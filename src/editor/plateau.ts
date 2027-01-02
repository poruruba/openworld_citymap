/**
 * 「PLATEAU を適用」: the dev server runs tools/fetch_plateau.py on this map (see vite.config.ts), then the page is
 * loaded again. Whether a map has had it is the date under "plateau" in its map.json, so it goes with the map: a map
 * downloaded again, or put back from map_backups/, has not.
 */
import { CELL_ID, CELL_NAME } from '../world/cells';
import { $, ed, undoStack, dirty } from './state';
import { status } from './panel';
import { save } from './file';

/** Show the state of the map just loaded: `date` is when it was applied, if it has been. */
export function showPlateau(date: string | undefined) {
  $<HTMLButtonElement>('plateau').disabled = !!date;
  $('plateau').textContent = date ? 'PLATEAU 適用済み' : 'PLATEAU を適用';
  $('plateau-note').textContent = date ? `${date} に適用。建物: 国土交通省 PLATEAU を加工して作成` : '';
}

async function apply() {
  if (!ed.loaded) return;
  const ok = confirm(
    `「${CELL_NAME}」の建物を、PLATEAU の形と高さに置き換えます。\n` +
      'エディタで直した建物も置き換わります（PLATEAU に建物がない所は残ります）。\n' +
      '今の地図は map_backups に残ります。よろしいですか？',
  );
  if (!ok) return;
  if (dirty()) await save(); // unsaved changes would be lost, and the tool works on the saved file
  if (dirty()) return; // the save failed and has said why
  const wait = $<HTMLDialogElement>('plateau-wait');
  wait.oncancel = (e) => e.preventDefault(); // Esc must not close it
  wait.showModal();
  ed.loaded = false; // nothing is to be saved over the file while it is being rewritten
  try {
    const r = await fetch('/__places/plateau', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: CELL_ID }) });
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
    ed.savedAt = undoStack.at(-1) ?? null;
    location.reload();
  } catch (err) {
    ed.loaded = true;
    wait.close();
    status('PLATEAU を適用できませんでした: ' + (err as Error).message, true);
  }
}

export function initPlateau() {
  $('plateau').onclick = () => void apply();
}
