/**
 * Taking what was edited in one map cell out to a file, and putting it into that cell again, here or on another
 * computer. The file holds what the editor changes; the terrain and the photos come with the downloaded map.
 * Writing goes through the editor's ordinary save, so it is checked and backed up the same way (see vite.config.ts).
 */
import { CELL_ID, CELL_NAME, cellDir, cellUrl } from '../world/cells';
import { savedMaps } from '../world/saved';
import { $, ed, undoStack, dirty } from './state';
import { status } from './panel';
import { save } from './file';

const FORMAT = 'citymap-edit';
const MAP_KEYS = ['nodes', 'edges', 'buildings', 'green', 'water', 'bare'] as const;

interface EditFile {
  format: typeof FORMAT;
  version: 1;
  cell: string;
  name: string;
  map: Record<(typeof MAP_KEYS)[number], any[]>;
  stores: any[];
  models: { file: string }[];
  landmarks: any[] | null;
  modelFiles: Record<string, string>; // placed models' GLB files, base64
  plateau?: string | null; // when PLATEAU was applied to these buildings; not in files written before this was noted
}

/** A file of a map (or of public/), null if there is none. */
async function json(path: string) {
  const r = await fetch('/' + path, { cache: 'no-store' });
  // the dev server answers a missing file with a page
  if (!r.ok || r.headers.get('content-type')?.includes('text/html')) return null;
  return r.json();
}

const toBase64 = (blob: Blob) =>
  new Promise<string>((done, failed) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result).split(',')[1] ?? '');
    r.onerror = () => failed(r.error);
    r.readAsDataURL(blob);
  });

async function exportEdits() {
  if (!ed.loaded) return;
  if (dirty()) await save(); // what is on screen is what goes out
  if (dirty()) return; // the save failed and has said why
  const dir = cellDir();
  const map = await json(dir + 'map.json');
  const models: EditFile['models'] = (await json(dir + 'models.json')) ?? [];
  const modelFiles: Record<string, string> = {};
  for (const file of new Set(models.map((m) => m.file))) {
    const r = await fetch('/models/' + encodeURIComponent(file));
    if (!r.ok || r.headers.get('content-type')?.includes('text/html')) throw new Error(`モデル ${file} を読み込めません`);
    modelFiles[file] = await toBase64(await r.blob());
  }
  const out: EditFile = {
    format: FORMAT,
    version: 1,
    cell: CELL_ID,
    name: CELL_NAME,
    map: Object.fromEntries(MAP_KEYS.map((k) => [k, map[k] ?? []])) as EditFile['map'],
    stores: (await json(dir + 'stores.json')) ?? [],
    models,
    landmarks: await json(dir + 'landmarks.json'),
    modelFiles,
    plateau: map.plateau ?? null,
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: 'application/json' }));
  const now = new Date(), two = (n: number) => String(n).padStart(2, '0');
  a.download = `${CELL_NAME}_${CELL_ID}_${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  status(`書き出しました。\n${a.download}`);
}

async function importEdits(file: File) {
  const data: EditFile = JSON.parse(await file.text());
  if (data?.format !== FORMAT || data.version !== 1 || !/^p\d{7}_\d{8}$/.test(data.cell) || !MAP_KEYS.every((k) => Array.isArray(data.map?.[k])))
    throw new Error('このエディタで書き出したファイルではありません。');
  const place = (await savedMaps()).find((m) => m.id === data.cell);
  if (!place) throw new Error(`このパソコンに「${data.name}」（${data.cell}）のマップがありません。\n「マップ選択」でそのマスを取得してから、読み込んでください。`);
  const unsaved = dirty() ? '\nこの画面の保存していない変更は消えます。' : '';
  // the file goes back to the cell it came from, whichever one is open here
  const what = place.id === CELL_ID
    ? `「${place.name}」の建物・道路・店などを、ファイルの内容に置き換えます。`
    : `【注意】今表示しているマスとは違う「${place.name}」のファイルです。\n「${place.name}」の画面に切り替え、建物・道路・店などファイルの内容に置き換えます。`;
  if (!confirm(`${what}${unsaved}\nよろしいですか？`)) return;
  status('読み込み中…');
  // the models first, so that the map never names one that is not there
  for (const [name, base64] of Object.entries(data.modelFiles ?? {})) {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const r = await fetch(`/__models/restore?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
  }
  const now = await json(`maps/${data.cell}/map.json`);
  const r = await fetch(`/__editor/save?cell=${data.cell}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...data.map,
      base: now.edges.length,
      waterBase: now.water?.length ?? 0,
      bareBase: now.bare?.length ?? 0,
      stores: data.stores,
      models: data.models,
      landmarks: data.landmarks ?? undefined,
      plateau: data.plateau,
    }),
  });
  if (!r.ok) throw new Error((await r.text()) || r.statusText);
  // nothing on this page is to be saved over what was just written, nor warned about on leaving
  ed.loaded = false;
  ed.savedAt = undoStack.at(-1) ?? null;
  location.href = cellUrl(place.id, place.name);
}

export function initTransfer() {
  const input = $<HTMLInputElement>('edits-input');
  $('export').onclick = () => exportEdits().catch((err) => status('書き出せませんでした: ' + (err as Error).message, true));
  $('import-edits').onclick = () => input.click();
  input.onchange = () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) importEdits(file).catch((err) => status('読み込めませんでした: ' + (err as Error).message, true));
  };
}
