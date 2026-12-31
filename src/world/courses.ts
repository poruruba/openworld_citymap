/**
 * The courses of the time trials: kept in this browser, made at random between named places (see tools/fetch_spots.py)
 * on the maps that are here, and gone to by loading the map the start is in.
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
  distance: number; // metres, as the crow flies
  level?: string; // of a race: how much damage (see core/damageLevel.ts)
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
export const courseName = (c: Course) => `${pointName(c.start)} → ${pointName(c.goal)} ・ 直線 ${length(c.distance)}`;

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

// ------------------------------------------------------------------ making one at random

interface Road {
  len: number;
  w: number;
  oneway: boolean;
  pts: Float32Array; // in its map's metres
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

/** A named place with a street beside it: a possible start or goal. */
interface Stop {
  map: Place;
  e: Road;
  s: number;
  name: string;
  lat: number;
  lon: number;
}
type Spot = [number, number, string]; // x, z, name
const files = new Map<string, Promise<Stop[]>>();
const read = <T>(id: string, name: string) => fetch(new URL(cellDir(id) + name, document.baseURI).href).then((r) => r.json() as Promise<T>);

/** The stops of a map: its named places, each on the nearest street on the ground, far enough inside the map. */
function stops(map: Place) {
  let f = files.get(map.id);
  if (f) return f;
  f = Promise.all([read<unknown>(map.id, 'map.json'), read<Spot[]>(map.id, 'spots.json')])
    .then(([raw, spots]) => {
      const data = parseMap(raw, new ArrayBuffer(0));
      const raised = new Set<number>();
      for (const e of data.edges) if (e.bridge) raised.add(e.a).add(e.b);
      const roads = data.edges.filter((e) => e.car && !e.bridge && !e.motorway && e.k <= 3 && !raised.has(e.a) && !raised.has(e.b));
      const out: Stop[] = [];
      for (const [x, z, name] of spots) {
        let best: { e: Road; s: number } | null = null, bd = 60;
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
        if (!best) continue;
        const at = along(best.e, best.s);
        if (Math.abs(at.x) < data.hx - 40 && Math.abs(at.z) < data.hz - 40) out.push({ map, ...best, name, lat: map.lat - at.z / M_LAT, lon: map.lon + at.x / mLon(map.lat) });
      }
      return out;
    })
    .catch(() => []); // a map without named places offers none
  files.set(map.id, f);
  return f;
}

/** A start or goal at a stop, facing towards `to` as far as the road goes that way, in the left-hand lane of two. */
function point(stop: Stop, to: Stop): Point {
  const at = along(stop.e, stop.s);
  const east = (to.lon - stop.lon) * mLon(stop.lat), south = -(to.lat - stop.lat) * M_LAT;
  const dir = stop.e.oneway || at.dx * east + at.dz * south >= 0 ? 1 : -1;
  const dx = at.dx * dir, dz = at.dz * dir, off = !stop.e.oneway && stop.e.w >= 5 ? stop.e.w / 4 : 0;
  return { cell: stop.map.id, name: stop.map.name, spot: stop.name, x: at.x + dz * off, z: at.z - dx * off, heading: Math.atan2(dx, dz), rise: 0 };
}

const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];
const metresBetween = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => Math.hypot((a.lat - b.lat) * M_LAT, (a.lon - b.lon) * mLon(a.lat));

/** The maps one can drive to from `home`: side by side with it, or with one that is, and so on. */
function reachable(home: Place, maps: Place[]) {
  const found = [home];
  for (let i = 0; i < found.length; i++)
    for (const m of maps)
      if (!found.includes(m) && Math.abs(m.lat - found[i].lat) * M_LAT + Math.abs(m.lon - found[i].lon) * mLon(m.lat) < 2300) found.push(m);
  return found;
}

/**
 * A start and a goal about `metres` apart in a straight line, both at named places, on maps that are here and can be
 * driven between. Null if none of a few tries finds such a pair.
 */
export async function randomCourse(metres: number, kind: VehicleKind): Promise<Course | null> {
  const maps = await savedMaps();
  const tried = new Set<string>();
  for (let n = 0; n < 6 && tried.size < maps.length; n++) {
    const home = pick(maps.filter((m) => !tried.has(m.id)));
    tried.add(home.id);
    const own = await stops(home);
    if (!own.length) continue;
    const near = reachable(home, maps).filter((m) => metresBetween(home, m) < metres * 1.15 + 3000);
    const all = (await Promise.all(near.map(stops))).flat();
    for (let k = 0; k < 30; k++) {
      const from = pick(own);
      const goals = all.filter((g) => g.name !== from.name && Math.abs(metresBetween(from, g) - metres) <= metres * 0.15);
      if (!goals.length) continue;
      const goal = pick(goals);
      return { id: Date.now(), kind, random: true, distance: metresBetween(from, goal), records: [], start: point(from, goal), goal: point(goal, from) };
    }
  }
  return null;
}
