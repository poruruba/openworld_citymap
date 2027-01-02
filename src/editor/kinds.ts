/**
 * How the kinds of thing on the map differ, in one table (KINDS): whether it is an outline with corners, what a click
 * hits, what the panel calls it, whether it can be deleted and turned. A new kind gets an entry here, its drawing in
 * draw.ts, and its place in load and save (file.ts).
 */
import { LANDMARK_KINDS, wheelRadius, type Landmark } from '../world/landmarks';
import type { Placed } from '../world/Models';
import { segmentT } from '../segment';
import { $, ed, items, show, shapes, view, bearing, type Item, type Layer, type Picked, type Poly, type Store } from './state';

export const STORE_KINDS: [string, string][] = [
  ['famima', 'ファミリーマート'], ['seven', 'セブン-イレブン'], ['lawson', 'ローソン'], ['lawson100', 'ローソンストア100'],
  ['daily', 'デイリーヤマザキ'], ['ministop', 'ミニストップ'], ['mcd','マクドナルド'], ['mos', 'モスバーガー'], ['yoshinoya', '吉野家'], ['matsuya', '松屋'],
  ['nakau', 'なか卯'], ['yayoi', 'やよい軒'], ['marugame', '丸亀製麺'], ['ohsho', '餃子の王将'], ['osakaohsho', '大阪王将'],
  ['tenichi', '天下一品'], ['ippudo', '一風堂'], ['daruma', '串かつだるま'], ['donkey', 'びっくりドンキー'],
  ['starbucks', 'スターバックス'], ['doutor', 'ドトール'], ['tullys', 'タリーズ'], ['stmarc', 'サンマルクカフェ'],
  ['tamade', 'スーパー玉出'], ['seijo', '成城石井'], ['donki', 'ドン・キホーテ'], ['daiso', 'ダイソー'], ['sugi', 'スギ薬局'],
  ['cocokara', 'ココカラファイン'], ['matsukiyo', 'マツモトキヨシ'], ['kokumin', 'コクミン'], ['daikoku', 'ダイコクドラッグ'], ['createsd', 'クリエイト'],
  ['aeon', 'イオン'], ['itoyokado', 'イトーヨーカドー'], ['apita', 'アピタ'],
  ['mufg', '三菱UFJ銀行'], ['resona', 'りそな銀行'], ['mizuho', 'みずほ銀行'], ['smbc', '三井住友銀行'],
  ['kansaimirai', '関西みらい銀行'], ['post', '郵便局'],
  ['yellowhat', 'イエローハット'], ['autobacs', 'オートバックス'],
  // filling stations: built by src/world/Fuel.ts
  ['gs', 'ガソリンスタンド'],
];
export const kindName = (k: string) => STORE_KINDS.find(([id]) => id === k)?.[1] ?? k;

function inside(p: number[], x: number, z: number) {
  let hit = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2)
    if (p[i + 1] > z !== p[j + 1] > z && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) hit = !hit;
  return hit;
}

// ------------------------------------------------------------------ models and landmarks
/** The footprint of a placed model on the ground, as x,z pairs (the same way the game turns it). */
export function outline(m: Placed) {
  const [w, d] = shapes.get(m.file) ?? [1, 1], s = m.width / Math.max(w, d), hx = (w * s) / 2, hz = (d * s) / 2;
  const turn = ((m.rot ?? 0) * Math.PI) / 180, cos = Math.cos(turn), sin = Math.sin(turn);
  return [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].flatMap(([x, z]) => [m.x + x * cos + z * sin, m.z - x * sin + z * cos]);
}
/** The tip of the arrow out of a model's front, which is also the handle that turns it. */
export function modelHandle(m: Placed): [number, number] {
  const p = outline(m), fx = (p[4] + p[6]) / 2, fz = (p[5] + p[7]) / 2, out = 12 / view.scale;
  const len = Math.hypot(fx - m.x, fz - m.z) || 1;
  return [fx + ((fx - m.x) / len) * out, fz + ((fz - m.z) / len) * out];
}
export const spanOf = (l: Landmark) => (l.kind === 'wheel' ? wheelRadius(l.height) * 2 : (LANDMARK_KINDS[l.kind]?.span ?? 30));
/** Where the arrow of a landmark ends, which is also the handle that turns it (never too small to take hold of). */
export function handleOf(l: Landmark): [number, number] {
  const turn = (l.dir * Math.PI) / 180, reach = Math.max(30, 40 / view.scale);
  return [l.x + Math.sin(turn) * reach, l.z - Math.cos(turn) * reach];
}
/** Whether the pointer is on the shape drawn for a landmark: the bar across it, not all the ground it sweeps. */
function onLandmark(l: Landmark, x: number, z: number) {
  const turn = (l.dir * Math.PI) / 180, ax = Math.cos(turn), az = Math.sin(turn), h = spanOf(l) / 2;
  const along = Math.max(-h, Math.min(h, (x - l.x) * ax + (z - l.z) * az));
  return Math.hypot(l.x + ax * along - x, l.z + az * along - z) < Math.max(8, 10 / view.scale);
}

// ------------------------------------------------------------------ the table
/** To the nearest 5 degrees; the number boxes take anything finer. */
const snap = (rad: number) => bearing(Math.round((rad * 180) / Math.PI / 5) * 5);

interface Kind {
  polygon: boolean; // an outline whose corners can be moved, added and taken out
  removable: boolean;
  shown(): boolean;
  info(item: Item): string;
  hit?(item: Item, x: number, z: number): boolean; // none: not picked by clicking
  handle?(item: Item): [number, number]; // the handle that turns it
  turnTo?(item: Item, x: number, z: number): void; // turn it so that the handle points at (x, z)
}

const polygon = (name: (n: number) => string, shown: () => boolean): Kind => ({
  polygon: true,
  removable: true,
  shown,
  info: (it) => name((it as Poly).pts.length / 2),
  hit: (it, x, z) => inside((it as Poly).pts, x, z),
});

export const KINDS: Record<Layer, Kind> = {
  building: polygon((n) => `建物 ・ 頂点 ${n}`, () => show.buildings),
  green: polygon((n) => `緑地\n頂点 ${n}`, () => show.green),
  water: polygon((n) => `水面\n頂点 ${n}`, () => show.water),
  bare: polygon((n) => `更地\n頂点 ${n}`, () => show.bare),
  store: {
    polygon: false,
    removable: true,
    shown: () => show.stores,
    info: (it) => `店: ${kindName((it as Store).kind)}`,
    hit: (it, x, z) => Math.hypot((it as Store).x - x, (it as Store).z - z) < 9 / view.scale,
  },
  // roads are worked on through their own modes, and are never picked
  road: { polygon: false, removable: true, shown: () => show.roads, info: () => '道' },
  model: {
    polygon: false,
    removable: true,
    shown: () => true,
    info: (it) => `モデル: ${(it as Placed).file}`,
    hit: (it, x, z) => inside(outline(it as Placed), x, z),
    handle: (it) => modelHandle(it as Placed),
    turnTo: (it, x, z) => {
      const m = it as Placed; // a model's front looks south at 0, and turns the other way round
      m.rot = snap(Math.atan2(x - m.x, z - m.z));
      $<HTMLInputElement>('rot').value = String(m.rot);
    },
  },
  landmark: {
    polygon: false,
    removable: false, // there is nothing to put it back with
    shown: () => true,
    info: (it) => `ランドマーク: ${LANDMARK_KINDS[(it as Landmark).kind]?.name ?? (it as Landmark).kind}`,
    hit: (it, x, z) => onLandmark(it as Landmark, x, z),
    handle: (it) => handleOf(it as Landmark),
    turnTo: (it, x, z) => {
      const l = it as Landmark;
      l.dir = snap(Math.atan2(x - l.x, l.z - z));
      $<HTMLInputElement>('dir').value = String(l.dir);
    },
  },
};

// ------------------------------------------------------------------ picking
/** The order clicks are offered in, what lies on top first. */
const PICK_ORDER: Layer[] = ['model', 'store', 'landmark', 'building', 'green', 'bare', 'water'];

/** Topmost item under the pointer. */
export function pick(x: number, z: number): Picked | null {
  for (const layer of PICK_ORDER) {
    const kind = KINDS[layer];
    if (!kind.shown()) continue;
    for (let i = items[layer].length - 1; i >= 0; i--) if (kind.hit!(items[layer][i], x, z)) return { layer, index: i };
  }
  return null;
}
/** Vertex of the selected polygon under the pointer (as an offset into pts), or -1. */
export function vertexAt(x: number, z: number) {
  if (!ed.selected || !KINDS[ed.selected.layer].polygon) return -1;
  const p = (items[ed.selected.layer][ed.selected.index] as Poly).pts, r = 7 / view.scale;
  for (let i = 0; i < p.length; i += 2) if (Math.hypot(p[i] - x, p[i + 1] - z) < r) return i;
  return -1;
}
/** Where on an outline a new corner would go for a double click at (x, z): the pts with it added, or null. */
export function withCorner(p: number[], x: number, z: number, corner: [number, number]) {
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length, sx = p[j] - p[i], sz = p[j + 1] - p[i + 1];
    const t = segmentT(x, z, p[i], p[i + 1], sx, sz);
    if (Math.hypot(p[i] + sx * t - x, p[i + 1] + sz * t - z) < 6 / view.scale && t > 0.05 && t < 0.95) return [...p.slice(0, i + 2), ...corner, ...p.slice(i + 2)];
  }
  return null;
}
