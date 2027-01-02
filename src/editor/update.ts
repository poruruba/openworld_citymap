/**
 * 「追加データを更新」: the dev server fetches again what is kept beside the map (toll gates, fork signs, filling
 * stations, tunnels, spots; see vite.config.ts). map.json and the shops, which the editor changes, are not touched.
 */
import { CELL_ID } from '../world/cells';
import { $ } from './state';
import { status } from './panel';

async function update() {
  const wait = $<HTMLDialogElement>('update-wait');
  wait.oncancel = (e) => e.preventDefault(); // Esc must not close it
  wait.showModal();
  try {
    const r = await fetch('/__places/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: CELL_ID }) });
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
    const { failed } = (await r.json()) as { failed: string[] };
    if (failed.length) status(`取得できなかったもの: ${failed.join('、')}（前のデータのままです）。少し待ってもう一度試してください。`, true);
    else status('追加データを更新しました。ゲームのページを再読み込みすると反映されます。');
  } catch (err) {
    status('追加データを更新できませんでした: ' + (err as Error).message, true);
  } finally {
    wait.close();
  }
}

export function initUpdate() {
  $('update-data').onclick = () => void update();
}
