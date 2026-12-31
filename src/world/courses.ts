/**
 * The courses of the time trials: kept in this browser, made at random between named places (see tools/fetch_spots.py)
 * on the maps that are here, their roads joined into one network, and gone to by loading the map the start is in.
 */
import { CELL_ID, addressLines, cellDir, cellUrl, type Place } from './cells';
import { parseMap } from './mapData';
import { savedMaps } from './saved';
import type { VehicleKind } from '../entities/Vehicle';

export interface Point {
  cell: string;
  name: string; // of the map
  spot?: string; // the named place it is at, in a course made at random
  x: number; // in that map's metres
  z: number;
  heading: number;
  rise: number; // above the ground (a deck, a tunnel)
}
export interface Result {
  time: number; // seconds
  damage: number; // per cent, of the player
  date: string;
}
export interface Course {
  id: number;
  start: Point;
  goal: Point;
  kind: VehicleKind;
  distance: number; // metres
  random?: boolean;
  records: Result[];
}
export interface Saved {
  courses: Course[];
}
export interface Run {
  course: number;
  elapsed: number;
  armed?: boolean; // on the way to the start, in another map
}

const STORE = 'citymap.trial';
export const RUN = 'citymap.trialRun';
export const DISTANCES = [1000, 5000, 10000, 20000];
const M_LAT = 110920;
const mLon = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180);
const middle = (cell: string) => cell.slice(1).split('_').map((v) => Number(v) / 1e5) as [number, number];

export const score = (r: Result) => r.time + r.damage; // 1 % of damage costs a second
export const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
export const length = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10}m` : `${(m / 1000).toFixed(1)}km`);
const town = (name: string) => addressLines(name).at(-1) ?? name;
export const pointName = (p: Point) => p.spot ?? town(p.name);
export const courseName = (c: Course) => `${pointName(c.start)} → ${pointName(c.goal)} ・ 道のり ${length(c.distance)}`;

export function lonLat(p: Point) {
  const [lat, lon] = middle(p.cell);
  return { lat: lat - p.z / M_LAT, lon: lon + p.x / mLon(lat) };
}
/** Where a point of any map lies in the metres of the map now loaded. */
export function here(p: Point) {
  if (p.cell === CELL_ID) return { x: p.x, z: p.z };
  const [lat, lon] = middle(CELL_ID), at = lonLat(p);
  return { x: (at.lon - lon) * mLon(lat), z: -(at.lat - lat) * M_LAT };
}

export function loadCourses(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? '') as Saved;
    if (Array.isArray(s.courses)) return s;
  } catch {
    // nothing saved yet, or not readable
  }
  return { courses: [] };
}
export function saveCourses(s: Saved) {
  try {
    localStorage.setItem(STORE, JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
}
/** Puts a course at the head of the list; random ones nobody finished make way. */
export function addCourse(s: Saved, c: Course) {
  s.courses = [c, ...s.courses.filter((o) => !(c.random && o.random && !o.records.length))];
}

/** The course being driven, for whatever else wants to show it (the map picker). */
export let active: Course | null = null;
export const setActive = (c: Course | null) => (active = c);

/** Load the map the start is in, with the player there and the countdown to come. */
export function goToStart(c: Course, time = 9, weather = 'clear') {
  const s = c.start;
  sessionStorage.setItem(RUN, JSON.stringify({ course: c.id, elapsed: 0, armed: true } satisfies Run));
  const u = new URL(cellUrl(s.cell, s.name));
  u.searchParams.set('enter', [s.x.toFixed(1), s.z.toFixed(1), s.heading.toFixed(3), 'car', c.kind, time.toFixed(3), weather, s.rise.toFixed(1), '0', '0'].join(','));
  location.href = u.toString();
}

// ------------------------------------------------------------------ the roads of several maps as one

interface Road {
  map: Place;
  a: number; // nodes of the joined network
  b: number;
  len: number;
  w: number;
  oneway: boolean;
  pts: Float32Array; // in its own map's metres
  open: boolean; // a street on the ground, clear of anything elevated: a start or a goal may be on it
}
interface Net {
  roads: Road[];
  adj: number[][];
  half: Map<string, { hx: number; hz: number }>;
}

const files = new Map<string, Promise<ReturnType<typeof parseMap> | null>>();
const read = (id: string) => {
  let f = files.get(id);
  if (!f)
    files.set(
      id,
      (f = fetch(new URL(cellDir(id) + 'map.json', document.baseURI).href)
        .then((r) => r.json())
        .then((raw) => parseMap(raw, new ArrayBuffer(0)))
        .catch(() => null)),
    );
  return f;
};

/** The car roads of these maps, joined where they meet at the edges. */
async function network(maps: Place[]): Promise<Net> {
  const [lat0, lon0] = [maps[0].lat, maps[0].lon];
  const net: Net = { roads: [], adj: [], half: new Map() };
  const edgeNodes = new Map<string, { id: number; x: number; z: number; map: string }[]>(); // by 8 m squares
  for (const map of maps) {
    const data = await read(map.id);
    if (!data) continue;
    net.half.set(map.id, data);
    const ox = (map.lon - lon0) * mLon(lat0), oz = -(map.lat - lat0) * M_LAT;
    const ids = new Map<number, number>();
    const node = (n: number) => {
      let id = ids.get(n);
      if (id !== undefined) return id;
      const x = data.nodes[n * 2], z = data.nodes[n * 2 + 1], gx = ox + x, gz = oz + z;
      // only a node at the edge of its map can be the same as one of the map next door
      const rim = Math.abs(x) > data.hx - 6 || Math.abs(z) > data.hz - 6;
      const cx = Math.floor(gx / 8), cz = Math.floor(gz / 8);
      for (let i = cx - 1; rim && id === undefined && i <= cx + 1; i++)
        for (let j = cz - 1; id === undefined && j <= cz + 1; j++)
          id = edgeNodes.get(`${i},${j}`)?.find((o) => o.map !== map.id && Math.hypot(o.x - gx, o.z - gz) < 6)?.id;
      if (id === undefined) id = net.adj.push([]) - 1;
      if (rim) {
        const key = `${cx},${cz}`;
        if (!edgeNodes.has(key)) edgeNodes.set(key, []);
        edgeNodes.get(key)!.push({ id, x: gx, z: gz, map: map.id });
      }
      ids.set(n, id);
      return id;
    };
    const raised = new Set<number>();
    for (const e of data.edges) if (e.bridge) raised.add(e.a).add(e.b);
    for (const e of data.edges) {
      if (!e.car) continue;
      const a = node(e.a), b = node(e.b), r = net.roads.length;
      const open = !e.bridge && !e.motorway && e.k <= 3 && !raised.has(e.a) && !raised.has(e.b);
      net.roads.push({ map, a, b, len: e.len, w: e.w, oneway: e.oneway, pts: e.pts, open });
      net.adj[a].push(r);
      net.adj[b].push(r);
    }
  }
  return net;
}

/** Shortest ways from a place on a road, up to `limit` metres: per node, the length and which way it set out. */
function ways(net: Net, from: Road, s0: number, limit: number) {
  const dist = new Map<number, { d: number; dir: 1 | -1 }>();
  const heap: [number, number][] = []; // [length, node]
  const push = (node: number, d: number, dir: 1 | -1) => {
    if (d > limit || d >= (dist.get(node)?.d ?? Infinity)) return;
    dist.set(node, { d, dir });
    let i = heap.push([d, node]) - 1;
    for (let up = (i - 1) >> 1; i && heap[up][0] > heap[i][0]; i = up, up = (i - 1) >> 1) [heap[up], heap[i]] = [heap[i], heap[up]];
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        let low = i;
        for (const c of [i * 2 + 1, i * 2 + 2]) if (c < heap.length && heap[c][0] < heap[low][0]) low = c;
        if (low === i) break;
        [heap[i], heap[low]] = [heap[low], heap[i]];
        i = low;
      }
    }
    return top;
  };
  push(from.b, from.len - s0, 1);
  if (!from.oneway) push(from.a, s0, -1);
  while (heap.length) {
    const [d, n] = pop(), at = dist.get(n)!;
    if (d > at.d) continue;
    for (const r of net.adj[n]) {
      const e = net.roads[r];
      if (e.a === n) push(e.b, d + e.len, at.dir);
      else if (!e.oneway) push(e.a, d + e.len, at.dir);
    }
  }
  /** How far to the point `s` along a road, and which way one sets out from the start. */
  return (e: Road, s: number): { d: number; dir: 1 | -1 } => {
    const a = dist.get(e.a), b = e.oneway ? undefined : dist.get(e.b);
    let best = { d: a ? a.d + s : Infinity, dir: a?.dir ?? (1 as 1 | -1) };
    if (b && b.d + e.len - s < best.d) best = { d: b.d + e.len - s, dir: b.dir };
    if (e === from && (!e.oneway || s >= s0) && Math.abs(s - s0) < best.d) best = { d: Math.abs(s - s0), dir: s >= s0 ? 1 : -1 };
    return best;
  };
}

/** The point `s` metres along a road, and the direction there. */
function along(e: Road, s: number) {
  const p = e.pts;
  for (let i = 0; ; i += 2) {
    const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz);
    if (s <= l || i + 4 >= p.length) {
      const t = l ? Math.min(1, s / l) : 0;
      return { x: p[i] + dx * t, z: p[i + 1] + dz * t, dx: dx / (l || 1), dz: dz / (l || 1) };
    }
    s -= l;
  }
}

/** A start or goal on a road, facing `dir` along it, in the left-hand lane where the road has two. */
function point(e: Road, s: number, dir: 1 | -1, spot: string): Point {
  const at = along(e, s), dx = at.dx * dir, dz = at.dz * dir;
  const off = !e.oneway && e.w >= 5 ? e.w / 4 : 0;
  return { cell: e.map.id, name: e.map.name, spot, x: at.x + dz * off, z: at.z - dx * off, heading: Math.atan2(dx, dz), rise: 0 };
}

/** The place on these roads nearest to (x, z) of their map, within `within` metres. */
function nearestOn(roads: Road[], x: number, z: number, within = 40) {
  let best: { e: Road; s: number } | null = null, bd = within;
  for (const e of roads) {
    const q = e.pts;
    let s = 0;
    for (let i = 0; i + 3 < q.length; i += 2) {
      const dx = q[i + 2] - q[i], dz = q[i + 3] - q[i + 1], l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - q[i]) * dx + (z - q[i + 1]) * dz) / l2));
      const d = Math.hypot(x - q[i] - dx * t, z - q[i + 1] - dz * t);
      if (d < bd) (bd = d), (best = { e, s: s + Math.sqrt(l2) * t });
      s += Math.sqrt(l2);
    }
  }
  return best as { e: Road; s: number } | null;
}

type Spot = [number, number, string]; // x, z, name
const spotFiles = new Map<string, Promise<Spot[]>>();
const readSpots = (id: string) => {
  let f = spotFiles.get(id);
  if (!f)
    spotFiles.set(
      id,
      (f = fetch(new URL(cellDir(id) + 'spots.json', document.baseURI).href)
        .then((r) => (r.ok ? (r.json() as Promise<Spot[]>) : []))
        .catch(() => [])),
    );
  return f;
};

interface Stop {
  e: Road;
  s: number;
  name: string;
}
/** The named places of a map that have a street of the network beside them, far enough inside to start or end at. */
async function stops(net: Net, id: string): Promise<Stop[]> {
  const h = net.half.get(id);
  if (!h) return [];
  const near = new Map<string, Road[]>(); // streets by 100 m squares
  for (const e of net.roads) {
    if (e.map.id !== id || !e.open) continue;
    const seen = new Set<string>();
    for (let s = 0; s <= e.len + 20; s += 20) {
      const at = along(e, Math.min(s, e.len));
      seen.add(`${Math.floor(at.x / 100)},${Math.floor(at.z / 100)}`);
    }
    for (const k of seen) {
      if (!near.has(k)) near.set(k, []);
      near.get(k)!.push(e);
    }
  }
  const out: Stop[] = [];
  for (const [x, z, name] of await readSpots(id)) {
    const roads: Road[] = [];
    const cx = Math.floor(x / 100), cz = Math.floor(z / 100);
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cz - 1; j <= cz + 1; j++) roads.push(...(near.get(`${i},${j}`) ?? []));
    const hit = nearestOn(roads, x, z, 60);
    if (!hit) continue;
    const at = along(hit.e, hit.s);
    if (Math.abs(at.x) < h.hx - 40 && Math.abs(at.z) < h.hz - 40) out.push({ ...hit, name });
  }
  return out;
}

const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];
const apart = (a: Place, b: Place) => Math.max(Math.abs(a.lat - b.lat) * M_LAT, Math.abs(a.lon - b.lon) * mLon(a.lat));

/**
 * A start and a goal about `metres` apart along the roads, both at named places, anywhere on the maps that are here;
 * over more than one map if the way leads there. Null if none of a few tries finds such a pair.
 */
export async function randomCourse(metres: number, kind: VehicleKind): Promise<Course | null> {
  const maps = await savedMaps();
  const tried = new Set<string>();
  for (let n = 0; n < 6 && tried.size < maps.length; n++) {
    const home = pick(maps.filter((m) => !tried.has(m.id)));
    tried.add(home.id);
    // the maps a way of that length from here could reach
    const near = [home, ...maps.filter((m) => m.id !== home.id && apart(home, m) < metres * 1.15 + 2100)];
    const net = await network(near);
    const own = await stops(net, home.id);
    if (!own.length) continue;
    const all = (await Promise.all(near.map((m) => stops(net, m.id)))).flat();
    for (let k = 0; k < 30; k++) {
      const from = pick(own);
      const way = ways(net, from.e, from.s, metres * 1.2);
      const goals = all
        .map((stop) => ({ ...stop, ...way(stop.e, stop.s) }))
        .filter((g) => g.name !== from.name && Math.abs(g.d - metres) <= metres * 0.15);
      if (!goals.length) continue;
      const goal = pick(goals);
      // the start faces the way to go
      return { id: Date.now(), kind, random: true, distance: goal.d, records: [], start: point(from.e, from.s, goal.dir, from.name), goal: point(goal.e, goal.s, 1, goal.name) };
    }
  }
  return null;
}
