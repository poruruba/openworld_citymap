/** Loading the map's files and saving them through the dev server (see vite.config.ts). */
import { CELL_ID, cellDir } from '../world/cells';
import { LANDMARKS, type Landmark } from '../world/landmarks';
import { laneWidth } from '../world/lanes';
import { canvas, ed, items, nodes, undoStack, view, photo, clone, dirty, type Poly, type Road, type Store } from './state';
import { refresh, status } from './panel';
import { listModels } from './models';
import { draw } from './draw';
import { showPlateau } from './plateau';

let fileRoads = 0; // roads in the file as last read or written: a save from an out-of-date page is refused
let fileWater = 0; // water outlines in the file, to notice that it was changed under this page
let fileBare = 0; // and the pieces of bare ground
let saving = false;

export async function save() {
  if (!ed.loaded || saving || !dirty()) return;
  saving = true;
  const top = undoStack.at(-1) ?? null;
  const ten = (p: number[]) => p.map((v) => Math.round(v * 10));
  // only the junctions some road still ends at; those made by cuts are numbered after the file's own
  const roads = items.road as Road[], mapNodes = ed.mapNodes;
  const made = [...new Set(roads.flatMap((r) => [r.a, r.b]).filter((n) => n >= mapNodes))].sort((a, b) => a - b);
  const id = (n: number) => (n < mapNodes ? n : mapNodes + made.indexOf(n));
  const count = roads.length, water = items.water.length, bare = items.bare.length;
  const nodeList = [...nodes.slice(0, mapNodes * 2), ...made.flatMap((n) => [nodes[n * 2], nodes[n * 2 + 1]])];
  const body = JSON.stringify({
    base: fileRoads,
    waterBase: fileWater,
    bareBase: fileBare,
    buildings: (items.building as Poly[]).map((b) => [Math.round(b.h! * 10), ten(b.pts)]),
    green: (items.green as Poly[]).map((g) => ten(g.pts)),
    water: (items.water as Poly[]).map((g) => ten(g.pts)),
    bare: (items.bare as Poly[]).map((g) => ten(g.pts)),
    stores: (items.store as Store[]).map((s) => [s.kind, s.x, s.z, s.name, ...(s.face === undefined ? [] : [s.face])]),
    nodes: ten(nodeList),
    models: items.model,
    landmarks: items.landmark.length ? items.landmark : undefined,
    edges: roads.map((r) => [id(r.a), id(r.b), ...r.raw, ten(r.pts), r.up, ...(r.lanes ? [r.lanes] : [])]),
  });
  status('保存中…');
  try {
    const r = await fetch(`/__editor/save?cell=${CELL_ID}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    if (r.status === 409) throw new Error('この画面を開いた後で、地図が変わっています。\nページを再読み込みしてから、もう一度編集してください。');
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
    ed.savedAt = top;
    fileRoads = count;
    fileWater = water;
    fileBare = bare;
    status('保存しました。\nゲームを再読み込みすると反映されます。');
  } catch (err) {
    status('保存できませんでした: ' + (err as Error).message, true);
  }
  saving = false;
  refresh();
}

export async function load() {
  const read = (name: string) => fetch('/' + cellDir() + name, { cache: 'no-store' });
  const get = async (name: string) => {
    const r = await read(name);
    if (!r.ok) throw new Error(`${name} を読み込めません（${r.status}）`);
    return r.json();
  };
  // a missing stores.json only means the map has no stores; a broken one must not be overwritten
  const [map, stores] = await Promise.all([get('map.json'), get('stores.json')]);
  const metres = (p: number[]) => p.map((v) => v / 10);
  ed.half = { x: map.hx, z: map.hz };
  nodes.push(...metres(map.nodes));
  ed.mapNodes = nodes.length / 2;
  // raw: class, width, car, ai, one way
  items.road = map.edges.map((e: any[]) => ({ a: e[0], b: e[1], raw: e.slice(2, 7), lanes: e[9] ?? 0, w: e[9] ? laneWidth(e[9], !!e[6]) : e[3] / 10, car: !!e[4], up: e[8] ?? 0, pts: metres(e[7]) }));
  items.building = map.buildings.map((b: any[]) => ({ h: b[0] / 10, pts: metres(b[1]) }));
  items.green = map.green.map((g: number[]) => ({ pts: metres(g) }));
  items.water = (map.water ?? []).map((g: number[]) => ({ pts: metres(g) }));
  items.bare = (map.bare ?? []).map((g: number[]) => ({ pts: metres(g) }));
  items.store = stores.map((s: any[]) => ({ kind: s[0], x: s[1], z: s[2], name: s[3] ?? '', ...(s[4] === undefined ? {} : { face: s[4] }) }));
  items.model = await read('models.json').then((r) => r.json()).catch(() => []);
  await listModels();
  const marks: Landmark[] = (await read('landmarks.json').then((r) => r.json()).catch(() => null)) ?? LANDMARKS[CELL_ID] ?? [];
  items.landmark = clone(marks);
  photo.onload = () => draw();
  photo.src = `/${cellDir()}ground.jpg`;
  fileRoads = items.road.length;
  fileWater = items.water.length;
  fileBare = items.bare.length;
  ed.loaded = true;
  showPlateau(map.plateau);
  view.scale = Math.min(canvas.clientWidth / (ed.half.x * 2), canvas.clientHeight / (ed.half.z * 2)) * 0.95;
  status(`読み込みました。\n建物 ${items.building.length} ・ 緑地 ${items.green.length} ・ 水面 ${items.water.length} ・ 更地 ${items.bare.length} ・ 店 ${items.store.length}`);
  refresh();
}
