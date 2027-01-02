/**
 * Heights of elevated roads (edges with `bridge` set). The map has no heights for them, so they are made up here:
 * an elevated stretch rides CLEARANCE above the ground under it per OSM layer, and the road carrying on from each
 * end climbs up to it at GRADE. Where no road carries on straight, the deck itself has to climb from that end.
 * Both the stretch and its ramps run in straight grades from end to end, not following the bumps of the ground
 * (which only shows through where it rises above the deck).
 *
 * A bridge with only water under it is not raised: it runs low from bank to bank. Raised, it looks wrong and pulls
 * the roads around it up.
 *
 * A road bridge over an expressway is the exception: its ends are ordinary junctions, so it stays level with them,
 * and it is the expressway that goes down far enough to pass underneath.
 */
import type { Edge, WorldData } from './WorldData';
import { contains, segmentT } from '../segment';

const CLEARANCE = 5.5; // metres above the ground per layer
const GRADE = 0.1; // how fast the deck rises from an end (hills under it add to the slope)
const STEP = 5; // metres between height samples along an edge
const JOIN = 80; // two elevated stretches closer than this along one road stay up in between

export interface Deck {
  step: number;
  y: Float32Array; // deck height at 0, step, 2 step ... along the edge
}

/** The height of the edge's deck beside (x, z); undefined for a road on the ground. */
export function deckAt(e: { pts: Float32Array; deck?: Deck }, x: number, z: number): number | undefined {
  if (!e.deck) return undefined;
  const p = e.pts;
  let best = Infinity, along = 0, run = 0;
  for (let i = 0; i + 3 < p.length; i += 2) {
    const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], len = Math.hypot(dx, dz) || 1;
    const t = segmentT(x, z, p[i], p[i + 1], dx, dz);
    const d = Math.hypot(x - p[i] - dx * t, z - p[i + 1] - dz * t);
    if (d < best) { best = d; along = run + len * t; }
    run += len;
  }
  return deckY(e.deck, along);
}

/** Deck height `dist` metres from the start of an edge. */
export function deckY(d: Deck, dist: number) {
  const u = Math.min(Math.max(dist / d.step, 0), d.y.length - 1.001);
  const i = Math.floor(u);
  return d.y[i] + (d.y[i + 1] - d.y[i]) * (u - i);
}

/** The point `s` metres along an edge. */
export function pointAlong(e: Edge, s: number): [number, number] {
  const p = e.pts;
  for (let i = 0, before = 0; ; i += 2) {
    const len = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
    if (s <= before + len || i + 4 >= p.length) {
      const t = len ? Math.max(0, Math.min(1, (s - before) / len)) : 0;
      return [p[i] + (p[i + 2] - p[i]) * t, p[i + 1] + (p[i + 3] - p[i + 1]) * t];
    }
    before += len;
  }
}

/** Unit vector along an edge, leaving `node`. */
function heading(e: Edge, node: number) {
  const p = e.pts, n = p.length;
  const x = e.a === node ? p[2] - p[0] : p[n - 4] - p[n - 2], z = e.a === node ? p[3] - p[1] : p[n - 3] - p[n - 1];
  const l = Math.hypot(x, z) || 1;
  return [x / l, z / l];
}

/**
 * The road carrying straight on from `from` at `node`, edge by edge, until `length` metres are covered, the road
 * stops going straight, or an elevated stretch is met (`end` is then the node where it starts).
 */
function onward(data: WorldData, from: Edge, node: number, length: number) {
  const path: { e: Edge; node: number; d: number }[] = []; // node: where the edge is entered, d: metres before it
  let d = 0, end = -1;
  while (d < length) {
    const [hx, hz] = heading(from, node);
    let next: Edge | null = null, best = -0.75; // no bend sharper than about 40 degrees
    for (const id of data.adj[node]) {
      const o = data.edges[id];
      if (o === from || !o.car || path.some((s) => s.e === o)) continue;
      const [ox, oz] = heading(o, node), c = hx * ox + hz * oz;
      if (c < best) {
        best = c;
        next = o;
      }
    }
    if (!next) break;
    if (next.bridge) {
      end = node;
      break;
    }
    path.push({ e: next, node, d });
    d += next.len;
    node = next.a === node ? next.b : next.a;
    from = next;
  }
  return { path, length: Math.min(d, length), end };
}

/** Where an elevated car road meets ordinary roads at one end: [node, the deck edge]. */
function ends(data: WorldData) {
  const count = new Map<number, Edge[]>();
  for (const e of data.edges)
    if (e.bridge)
      for (const n of [e.a, e.b]) {
        if (!count.has(n)) count.set(n, []);
        count.get(n)!.push(e);
      }
  return [...count].filter(([, es]) => es.length === 1 && es[0].car).map(([n, es]) => [n, es[0]] as const);
}

interface Crossing { x: number; z: number; over: Edge; s: number; under: Edge } // s: metres along `over`

/**
 * The elevated roads that cross over an expressway, each with all the deck it is joined to, and where they do.
 * (An expressway on an equal or higher OSM layer is the one on top, and is not counted.)
 */
function overpasses(data: WorldData) {
  const grid = new Map<string, { e: Edge; i: number }[]>(); // expressway segments, in 50 m squares
  const squares = (p: Float32Array, i: number) => {
    const out: string[] = [];
    for (let x = Math.floor(Math.min(p[i], p[i + 2]) / 50); x <= Math.floor(Math.max(p[i], p[i + 2]) / 50); x++)
      for (let z = Math.floor(Math.min(p[i + 1], p[i + 3]) / 50); z <= Math.floor(Math.max(p[i + 1], p[i + 3]) / 50); z++) out.push(`${x},${z}`);
    return out;
  };
  for (const e of data.edges)
    if (e.motorway)
      for (let i = 0; i + 2 < e.pts.length; i += 2)
        for (const k of squares(e.pts, i)) {
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k)!.push({ e, i });
        }

  const crossings: Crossing[] = [];
  for (const o of data.edges) {
    if (!o.bridge || o.motorway) continue;
    const p = o.pts;
    for (let i = 0, run = 0; i + 2 < p.length; run += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]), i += 2)
      for (const k of squares(p, i))
        for (const { e, i: j } of grid.get(k) ?? []) {
          if (o.bridge <= e.bridge) continue;
          const q = e.pts, ax = p[i + 2] - p[i], az = p[i + 3] - p[i + 1], bx = q[j + 2] - q[j], bz = q[j + 3] - q[j + 1];
          const det = ax * bz - az * bx;
          if (Math.abs(det) < 1e-6) continue;
          const t = ((q[j] - p[i]) * bz - (q[j + 1] - p[i + 1]) * bx) / det, u = ((q[j] - p[i]) * az - (q[j + 1] - p[i + 1]) * ax) / det;
          if (t < 0 || t > 1 || u < 0 || u > 1) continue;
          crossings.push({ x: p[i] + ax * t, z: p[i + 1] + az * t, over: o, s: run + Math.hypot(ax, az) * t, under: e });
        }
  }
  const over = new Set(crossings.map((c) => c.over));
  for (const e of over) // a Set keeps growing while it is walked
    for (const n of [e.a, e.b]) for (const id of data.adj[n]) if (data.edges[id].bridge && !data.edges[id].motorway) over.add(data.edges[id]);
  return { over, crossings };
}

/** Whether the segments a-b and c-d cross; meeting at an end does not count. */
function cross(a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) {
  const ax = a[i + 2] - a[i], az = a[i + 3] - a[i + 1], bx = b[j + 2] - b[j], bz = b[j + 3] - b[j + 1];
  const det = ax * bz - az * bx;
  if (Math.abs(det) < 1e-6) return false;
  const t = ((b[j] - a[i]) * bz - (b[j + 1] - a[i + 1]) * bx) / det, u = ((b[j] - a[i]) * az - (b[j + 1] - a[i + 1]) * ax) / det;
  return t > 0.001 && t < 0.999 && u > 0.001 && u < 0.999;
}

/**
 * The car bridges over water and nothing but water (no lower road and no railway crosses them), which stay low. A
 * bridge of several pieces is judged as a whole. One over dry land is raised as designated (it may have been set by
 * hand in the editor).
 */
function waterBridges(data: WorldData) {
  const low = new Set<Edge>(), seen = new Set<Edge>();
  for (const first of data.edges) {
    if (!first.car || !first.bridge || seen.has(first)) continue;
    const group = [first];
    seen.add(first);
    for (const e of group) // grows while it is walked
      for (const n of [e.a, e.b])
        for (const id of data.adj[n]) {
          const o = data.edges[id];
          if (o.car && o.bridge && !seen.has(o)) {
            seen.add(o);
            group.push(o);
          }
        }
    let wet = false, over = false;
    for (const e of group) {
      const p = e.pts;
      for (let i = 0; i + 2 < p.length && !over; i += 2) {
        const parts = Math.max(1, Math.ceil(Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]) / STEP));
        for (let k = 0; k <= parts && !wet; k++) {
          const x = p[i] + ((p[i + 2] - p[i]) * k) / parts, z = p[i + 1] + ((p[i + 3] - p[i + 1]) * k) / parts;
          wet = data.water.some((q) => contains(q, x, z)) && !data.bare.some((q) => contains(q, x, z));
        }
        const under = (q: Float32Array) => {
          for (let j = 0; j + 2 < q.length; j += 2) if (cross(p, i, q, j)) return true;
          return false;
        };
        over = data.rails.some(under) || data.edges.some((o) => o.car && o.bridge < e.bridge && under(o.pts));
      }
    }
    if (wet && !over) for (const e of group) low.add(e);
  }
  return low;
}

/**
 * The value of `bridge` (e[8] of map.json) that makes a path a footbridge, set in the editor. What is marked is the
 * walkway at the top: it is level from end to end, and the paths joined to it climb up to it (see joinPaths).
 */
export const FOOTBRIDGE = 2;
const FOOTBRIDGE_HEIGHT = 4; // metres from the ground to the walkway, 3.4 m clear under the girder
export const isFootbridge = (e: { car: boolean; bridge: number }) => !e.car && e.bridge === FOOTBRIDGE;

/** Give each footbridge, with all the walkway joined to it, one height: clear of the ground at its higher end. */
function levelFootbridges(data: WorldData, ground: (x: number, z: number) => number, all: Set<Edge>) {
  const left = new Set(all);
  for (const first of all) {
    if (!left.delete(first)) continue;
    const group = [first];
    for (const e of group) // grows while it is walked
      for (const n of [e.a, e.b]) for (const id of data.adj[n]) if (left.delete(data.edges[id])) group.push(data.edges[id]);
    const at = (n: number) => ground(data.nodes[n * 2], data.nodes[n * 2 + 1]);
    const nodes = group.flatMap((e) => [e.a, e.b]);
    const ends = nodes.filter((n) => nodes.indexOf(n) === nodes.lastIndexOf(n));
    let level = Math.max(...(ends.length ? ends : nodes).map(at)) + FOOTBRIDGE_HEIGHT;
    // never into a rise of the ground between the ends
    for (const e of group) for (let s = 0; s <= e.len; s += STEP) level = Math.max(level, ground(...pointAlong(e, s)) + 0.5);
    for (const e of group) {
      const count = Math.max(1, Math.ceil(e.len / STEP));
      e.bridge = FOOTBRIDGE;
      e.deck = { step: e.len / count, y: new Float32Array(count + 1).fill(level) };
    }
  }
}

export function buildDecks(data: WorldData, ground: (x: number, z: number) => number) {
  // footbridges have rules of their own: out of the way of those for roads until the end
  const footbridges = new Set(data.edges.filter(isFootbridge));
  for (const e of footbridges) e.bridge = 0;
  for (const e of data.edges) e.elevated = !e.car && !!e.bridge; // before the rules below add to `bridge`
  // a short gap between two elevated stretches would only make a dip: raise it too
  for (const [n, e] of ends(data)) {
    const gap = onward(data, e, n, JOIN);
    if (gap.end >= 0) for (const s of gap.path) s.e.bridge = e.bridge;
  }
  const low = waterBridges(data);
  const { over, crossings } = overpasses(data);
  // the roads that will climb up to each end
  const ramps = new Map<number, ReturnType<typeof onward> & { layer: number; from: Edge }>();
  for (const [n, e] of ends(data)) {
    if (over.has(e) || low.has(e)) continue;
    const r = onward(data, e, n, (CLEARANCE * e.bridge) / GRADE);
    if (r.path.length) ramps.set(n, { ...r, layer: e.bridge, from: e });
  }
  const bridges = data.edges.filter((e) => e.bridge);
  const links = new Map<number, Edge[]>(); // node -> bridge edges at it
  for (const e of bridges)
    for (const n of [e.a, e.b]) {
      if (!links.has(n)) links.set(n, []);
      links.get(n)!.push(e);
    }
  const clear = new Map<number, number>(), far = new Map<number, number>(), level = new Map<number, number>();
  const anchors = new Set<number>(); // where an elevated stretch ends on an ordinary road, so sits on the ground
  for (const [n, es] of links) {
    clear.set(n, CLEARANCE * Math.max(...es.map((e) => (over.has(e) || low.has(e) ? 0 : e.bridge))));
    // side streets along the way pass underneath: only the end of the stretch comes down to meet them
    // (a road comes down onto a road; a footbridge may also come down onto a path)
    const car = es.some((e) => e.car);
    const inside = Math.abs(data.nodes[n * 2]) < data.hx - 5 && Math.abs(data.nodes[n * 2 + 1]) < data.hz - 5; // not carrying on into the next map
    const deadEnd = !car && inside && data.adj[n].length === 1;
    if (es.length === 1 && (deadEnd || data.adj[n].some((id) => !data.edges[id].bridge && (data.edges[id].car || !car)))) {
      anchors.add(n);
      far.set(n, ramps.get(n)?.length ?? 0); // as good as that far from the ground already
      level.set(n, ground(data.nodes[n * 2], data.nodes[n * 2 + 1]));
    }
  }
  // far: distance along the decks to the nearest end that is on the ground
  for (let changed = true; changed; ) {
    changed = false;
    for (const e of bridges)
      for (const [from, to] of [[e.a, e.b], [e.b, e.a]]) {
        const v = (far.get(from) ?? Infinity) + e.len;
        if (v < (far.get(to) ?? Infinity) - 0.01) {
          far.set(to, v);
          changed = true;
        }
      }
  }
  // level: the straight run between those ends, relaxed over the bridge graph
  let mean = 0;
  for (const n of anchors) mean += level.get(n)! / anchors.size;
  for (const n of links.keys()) if (!level.has(n)) level.set(n, far.has(n) ? mean : -Infinity);
  for (let pass = 0; pass < 300; pass++)
    for (const [n, es] of links) {
      if (anchors.has(n) || !far.has(n)) continue;
      let sum = 0, weight = 0;
      for (const e of es) {
        const w = 1 / Math.max(1, e.len);
        sum += level.get(e.a === n ? e.b : e.a)! * w;
        weight += w;
      }
      level.set(n, sum / weight);
    }

  for (const e of bridges) {
    const count = Math.max(1, Math.ceil(e.len / STEP)), step = e.len / count;
    const y = new Float32Array(count + 1);
    const p = e.pts;
    let seg = 0, before = 0; // segment holding the sample, and the length ahead of it
    for (let i = 0; i <= count; i++) {
      const s = i * step;
      let len = Math.hypot(p[seg + 2] - p[seg], p[seg + 3] - p[seg + 1]);
      while (s > before + len && seg + 4 < p.length) {
        before += len;
        seg += 2;
        len = Math.hypot(p[seg + 2] - p[seg], p[seg + 3] - p[seg + 1]);
      }
      const t = len ? Math.min(1, (s - before) / len) : 0, f = s / (e.len || 1);
      const g = ground(p[seg] + (p[seg + 2] - p[seg]) * t, p[seg + 1] + (p[seg + 3] - p[seg + 1]) * t);
      const rise = clear.get(e.a)! * (1 - f) + clear.get(e.b)! * f;
      // a stretch with no way down inside the map simply rides at full height
      if (!far.has(e.a)) y[i] = g + rise;
      else {
        const run = Math.min(far.get(e.a)! + s, far.get(e.b)! + (e.len - s));
        const flat = level.get(e.a)! * (1 - f) + level.get(e.b)! * f;
        y[i] = Math.max(g + Math.min(0.5, run * GRADE), flat + Math.min(rise, GRADE * run));
      }
    }
    // take the roughness of the ground out of the deck, keeping the ends where they meet their neighbours
    for (let pass = 0; pass < 8; pass++)
      for (let i = 1, before = y[0]; i < count; i++) {
        const here = y[i];
        y[i] = (before + 2 * here + y[i + 1]) / 4;
        before = here;
      }
    e.deck = { step, y };
  }

  // the ramps: ordinary road up to each end, in one straight grade from the ground to the height of the deck there
  for (const [n, r] of ramps) {
    if (!anchors.has(n)) continue;
    const top = r.from.deck!.y[r.from.a === n ? 0 : r.from.deck!.y.length - 1];
    let foot = top; // ground height where the ramp starts
    for (const { e, node, d } of r.path)
      if (r.length <= d + e.len + 0.01) {
        const [x, z] = pointAlong(e, node === e.a ? r.length - d : e.len - (r.length - d));
        foot = ground(x, z);
        break;
      }
    for (const { e, node, d } of r.path) {
      const count = Math.max(1, Math.ceil(e.len / STEP)), step = e.len / count;
      const y = new Float32Array(count + 1);
      for (let i = 0; i <= count; i++) {
        const s = i * step;
        const g = ground(...pointAlong(e, s));
        const along = d + (node === e.a ? s : e.len - s); // metres from the end of the elevated stretch
        const line = along < r.length ? top + ((foot - top) * along) / r.length : -Infinity;
        y[i] = Math.max(g, line, e.deck?.y[i] ?? -Infinity); // two ramps may share a road
      }
      e.deck = { step, y };
    }
  }
  for (const [n, r] of ramps) if (anchors.has(n)) for (const { e } of r.path) e.bridge ||= r.layer;
  smoothExpressways(data, ground, over, crossings);
  levelPathBridges(data, ground, over);
  levelFootbridges(data, ground, footbridges);
}

const DIP = 2; // metres the ground has to fall below the level line for a path bridge to span it

/**
 * The way on from a path bridge's end at `node` to the higher ground it starts from: the paths carrying straight on,
 * as far as the ground keeps climbing. `length` is the metres from `node` to the highest point met.
 */
function uphill(data: WorldData, ground: (x: number, z: number) => number, from: Edge, node: number) {
  const path: { e: Edge; node: number; d: number }[] = [];
  let top = ground(data.nodes[node * 2], data.nodes[node * 2 + 1]), length = 0, d = 0;
  while (d < JOIN) {
    const [hx, hz] = heading(from, node);
    let next: Edge | null = null, best = -0.75; // no bend sharper than about 40 degrees
    for (const id of data.adj[node]) {
      const o = data.edges[id];
      if (o === from || o.car || o.elevated || path.some((s) => s.e === o)) continue;
      const [ox, oz] = heading(o, node), c = hx * ox + hz * oz;
      if (c < best) {
        best = c;
        next = o;
      }
    }
    if (!next) break;
    path.push({ e: next, node, d });
    let fell = false;
    for (let s = 0; !fell; s = Math.min(next.len, s + STEP)) {
      const h = ground(...pointAlong(next, node === next.a ? s : next.len - s));
      if (h > top + 0.05) {
        top = h;
        length = d + s;
      }
      fell = h < top - 0.5 || d + s >= JOIN;
      if (s >= next.len) break;
    }
    if (fell) break;
    d += next.len;
    node = next.a === node ? next.b : next.a;
    from = next;
  }
  return { path, top, length };
}

/**
 * A path marked elevated over a dip (a road in a cutting, a valley) runs straight from the high ground on one side to
 * that on the other, including the paths that lead down to it from there. Path bridges joined to road bridges, or
 * crossing an expressway, keep the heights those gave them.
 */
function levelPathBridges(data: WorldData, ground: (x: number, z: number) => number, over: Set<Edge>) {
  const left = new Set(data.edges.filter((e) => e.elevated));
  for (const first of left) {
    left.delete(first);
    const group = [first];
    for (const e of group) // grows while it is walked
      for (const n of [e.a, e.b]) for (const id of data.adj[n]) if (left.delete(data.edges[id])) group.push(data.edges[id]);
    const touching = group.flatMap((e) => [e.a, e.b]);
    if (touching.some((n) => data.adj[n].some((id) => data.edges[id].car && data.edges[id].bridge))) continue;
    if (group.some((e) => over.has(e))) continue;
    // only a plain run with two ends
    const ends = touching.filter((n) => touching.indexOf(n) === touching.lastIndexOf(n));
    if (ends.length !== 2) continue;
    const run: { e: Edge; node: number }[] = []; // the group in order from ends[0]
    for (let n = ends[0]; run.length < group.length; ) {
      const e = group.find((g) => (g.a === n || g.b === n) && !run.some((r) => r.e === g));
      if (!e) break;
      run.push({ e, node: n });
      n = e.a === n ? e.b : e.a;
    }
    if (run.length !== group.length) continue;
    const span = run.reduce((sum, r) => sum + r.e.len, 0);
    const last = run[run.length - 1];
    const head = uphill(data, ground, run[0].e, ends[0]), tail = uphill(data, ground, last.e, ends[1]);
    const total = head.length + span + tail.length;
    const line = (s: number) => head.top + ((tail.top - head.top) * s) / (total || 1); // s: metres from the head's top

    // the pieces to set, each with the metres along the line at a distance into it from `node`
    const parts: { e: Edge; node: number; s: (into: number) => number }[] = [];
    let at = head.length;
    for (const { e, node } of run) {
      const start = at;
      parts.push({ e, node, s: (into) => start + into });
      at += e.len;
    }
    for (const { e, node, d } of head.path) parts.push({ e, node, s: (into) => head.length - d - into });
    for (const { e, node, d } of tail.path) parts.push({ e, node, s: (into) => head.length + span + d + into });

    const sampled = parts.map(({ e, node, s }) => {
      const count = Math.max(1, Math.ceil(e.len / STEP)), step = e.len / count;
      const g = Float32Array.from({ length: count + 1 }, (_v, i) => ground(...pointAlong(e, i * step)));
      const y = g.map((h, i) => {
        const along = s(node === e.a ? i * step : e.len - i * step);
        return along >= 0 && along <= total ? Math.max(h, line(along)) : h;
      });
      return { e, step, g, y };
    });
    if (!sampled.some(({ g, y }) => y.some((h, i) => h - g[i] > DIP))) continue;
    for (const { e, step, y } of sampled) {
      if (y.every((h, i) => h - ground(...pointAlong(e, i * step)) < 0.05) && !e.elevated) continue;
      e.deck = { step, y };
      e.bridge ||= 1;
    }
  }
}

const PATH_GRADE = 0.5; // steps up to a footbridge, as steep as real stairs

/**
 * Make the roads at a junction arrive at one height. The rules above work road by road, so some can end up higher than
 * the others (beside an expressway cutting, say): the lower ones climb to meet them, expressway slip roads too.
 * Call before joinPaths, which follows these heights.
 */
export function joinRoads(data: WorldData, ground: (x: number, z: number) => number) {
  const top = new Map<number, number>(); // node -> the height to be reached there
  const todo: number[] = [];
  const reach = (n: number, h: number) => {
    if (h <= (top.get(n) ?? ground(data.nodes[n * 2], data.nodes[n * 2 + 1])) + 0.05) return;
    top.set(n, h);
    todo.push(n);
  };
  for (const e of data.edges) {
    if (!e.car || !e.deck) continue;
    reach(e.a, e.deck.y[0]);
    reach(e.b, e.deck.y[e.deck.y.length - 1]);
  }
  for (let q = 0; q < todo.length; q++)
    for (const id of data.adj[todo[q]]) {
      const e = data.edges[id];
      if (e.car) reach(e.a === todo[q] ? e.b : e.a, top.get(todo[q])! - GRADE * e.len);
    }
  for (const e of data.edges) {
    const a = top.get(e.a) ?? -Infinity, b = top.get(e.b) ?? -Infinity;
    if (!e.car || (a === -Infinity && b === -Infinity)) continue;
    const count = e.deck ? e.deck.y.length - 1 : Math.max(1, Math.ceil(e.len / STEP)), step = e.len / count;
    const now = Float32Array.from({ length: count + 1 }, (_v, i) => e.deck?.y[i] ?? ground(...pointAlong(e, i * step)));
    const y = now.map((h, i) => Math.max(h, a - GRADE * i * step, b - GRADE * (e.len - i * step)));
    if (y.every((h, i) => h - now[i] < 0.05)) continue; // already there
    e.deck = { step, y };
    e.bridge ||= 1;
  }
}

/**
 * Make paths meet what they join. Where a footbridge or an elevated road is up in the air at a junction, each path
 * there, on the ground or on a lower deck, climbs to it, but where a path crosses a road on the ground it stays
 * down. Call once the ground has its final shape: water lowers and raises it after the decks are built.
 */
export function joinPaths(data: WorldData, ground: (x: number, z: number) => number) {
  const top = new Map<number, number>(); // node -> the height to be reached there
  const todo: number[] = [];
  // worked out before any path is given a deck: these points stay on the ground
  const crossing = new Set<number>();
  for (const e of data.edges) if (e.car && !e.deck) crossing.add(e.a).add(e.b);
  // and so does a dead end inside the map: a path leading up to nowhere would hang in the air
  data.adj.forEach((ids, n) => {
    if (ids.length === 1 && Math.abs(data.nodes[n * 2]) < data.hx - 5 && Math.abs(data.nodes[n * 2 + 1]) < data.hz - 5) crossing.add(n);
  });
  const reach = (n: number, h: number) => {
    if (crossing.has(n)) return;
    if (h <= (top.get(n) ?? ground(data.nodes[n * 2], data.nodes[n * 2 + 1])) + 0.05) return;
    top.set(n, h);
    todo.push(n);
  };
  for (const e of data.edges) {
    if (!e.deck || e.motorway) continue; // nobody walks up to an expressway
    const { step, y } = e.deck;
    if (!e.car) for (let i = 0; i < y.length; i++) y[i] = Math.max(y[i], ground(...pointAlong(e, i * step)));
    reach(e.a, y[0]);
    reach(e.b, y[y.length - 1]);
  }
  for (let q = 0; q < todo.length; q++)
    for (const id of data.adj[todo[q]]) {
      const e = data.edges[id];
      if (!e.car) reach(e.a === todo[q] ? e.b : e.a, top.get(todo[q])! - PATH_GRADE * e.len);
    }
  for (const e of data.edges) {
    const a = top.get(e.a) ?? -Infinity, b = top.get(e.b) ?? -Infinity;
    if (e.car || (a === -Infinity && b === -Infinity)) continue;
    const count = e.deck ? e.deck.y.length - 1 : Math.max(1, Math.ceil(e.len / STEP)), step = e.len / count;
    // down to a crossing within this path, steeper than usual if it has to be
    const slope = (h: number, end: number) => (crossing.has(end) ? Math.max(PATH_GRADE, (h - ground(data.nodes[end * 2], data.nodes[end * 2 + 1])) / (e.len || 1)) : PATH_GRADE);
    const ka = slope(a, e.b), kb = slope(b, e.a);
    const y = Float32Array.from({ length: count + 1 }, (_v, i) =>
      Math.max(e.deck?.y[i] ?? ground(...pointAlong(e, i * step)), a - ka * i * step, b - kb * (e.len - i * step)));
    e.deck = { step, y };
    e.bridge ||= 1;
  }
}

const MOTORWAY_GRADE = 0.05;
const SMOOTHING = 200; // passes; each sample ends up averaged over about 50 m either way

/**
 * Expressways are engineered smooth, on the ground as much as above it. All of them, with the bridges joined to
 * them, get one profile worked out over the whole network: no steeper than MOTORWAY_GRADE, filling dips and
 * cutting into rises (carve() then digs the ground away), keeping the height of the bridges, and down on the
 * ground where they meet ordinary roads (the one thing that can force a steeper stretch).
 */
function smoothExpressways(data: WorldData, ground: (x: number, z: number) => number, over: Set<Edge>, crossings: Crossing[]) {
  const set = new Set(data.edges.filter((e) => e.motorway));
  for (const e of set) // a Set keeps growing while it is walked
    for (const n of [e.a, e.b]) for (const id of data.adj[n]) if (data.edges[id].car && data.edges[id].deck && !over.has(data.edges[id])) set.add(data.edges[id]);

  const y: number[] = [], floor: number[] = [], links: [number, number][][] = []; // links: [sample, metres]
  const sample = (x: number, z: number) => {
    floor.push(ground(x, z));
    y.push(floor[floor.length - 1]);
    links.push([]);
    return y.length - 1;
  };
  const atNode = new Map<number, number>();
  const nodeSample = (n: number) => {
    if (!atNode.has(n)) atNode.set(n, sample(data.nodes[n * 2], data.nodes[n * 2 + 1]));
    return atNode.get(n)!;
  };
  const chains: { e: Edge; ids: number[] }[] = [];
  for (const e of set) {
    const count = Math.max(1, Math.ceil(e.len / STEP)), step = e.len / count;
    const ids = [nodeSample(e.a)];
    for (let i = 1; i < count; i++) ids.push(sample(...pointAlong(e, i * step)));
    ids.push(nodeSample(e.b));
    ids.forEach((v, i) => {
      if (e.deck) y[v] = Math.max(y[v], deckY(e.deck, i * step));
      if (i) {
        links[v].push([ids[i - 1], step]);
        links[ids[i - 1]].push([v, step]);
      }
    });
    chains.push({ e, ids });
  }

  /** Spread heights over the network, changing by at most the grade: the highest (or lowest) that any source allows. */
  const spread = (from: number[], up: boolean) => {
    const out = from.slice(), todo = out.map((_h, v) => v).filter((v) => Number.isFinite(out[v]));
    for (let q = 0; q < todo.length; q++)
      for (const [w, d] of links[todo[q]]) {
        const h = up ? out[todo[q]] - MOTORWAY_GRADE * d : out[todo[q]] + MOTORWAY_GRADE * d;
        if (up ? h > out[w] + 0.01 : h < out[w] - 0.01) {
          out[w] = h;
          todo.push(w);
        }
      }
    return out;
  };
  const fixed = new Set<number>();
  for (const [n, v] of atNode) if (data.adj[n].some((id) => data.edges[id].car && !set.has(data.edges[id]))) fixed.add(v);
  // the window left open by the junctions with ordinary roads, and by the roads that cross over
  const limit = y.map((_h, v) => (fixed.has(v) ? floor[v] : Infinity));
  for (const c of crossings) {
    const ids = chains.find((k) => k.e === c.under)?.ids, roof = deckY(c.over.deck!, c.s) - CLEARANCE;
    if (!ids) continue;
    const step = c.under.len / (ids.length - 1), reach = c.over.w / 2 + 6;
    ids.forEach((v, i) => {
      const [x, z] = pointAlong(c.under, i * step);
      if (Math.hypot(x - c.x, z - c.z) < reach) limit[v] = Math.min(limit[v], roof);
    });
  }
  const cap = spread(limit, false);
  const least = spread(y.map((_h, v) => (fixed.has(v) ? floor[v] : -Infinity)), true);
  const hold = (v: number, h: number) => (least[v] > cap[v] ? (least[v] + cap[v]) / 2 : Math.max(least[v], Math.min(cap[v], h)));
  // half cut, half fill; the bridges stay as high as they were
  const cut = spread(y, false), fill = spread(y, true), bridge = spread(y.map((h, v) => (h - floor[v] > 1 ? h : -Infinity)), true);
  for (let v = 0; v < y.length; v++) y[v] = hold(v, Math.max(bridge[v], (cut[v] + fill[v]) / 2));
  const smooth = () => {
    for (let v = 0; v < y.length; v++) {
      if (fixed.has(v) || !links[v].length) continue;
      let sum = 0;
      for (const [w] of links[v]) sum += y[w];
      y[v] = hold(v, (y[v] + sum / links[v].length) / 2);
    }
  };
  for (let pass = 0; pass < SMOOTHING; pass++) smooth();
  // carriageways that lie over one another side by side are one surface: bring them to one height
  const pairs = sideBySide(chains, y);
  // but not lower over a tunnel: the ground dug away with it would leave the road beneath no cover (tunnels.ts)
  const keep = overTunnels(data, chains, y);
  const move = (v: number, by: number) => {
    if (!fixed.has(v)) y[v] = Math.max(hold(v, y[v] + by), keep.get(v) ?? -Infinity);
  };
  for (let pass = 0; pairs.length && pass < SMOOTHING; pass++) {
    smooth();
    for (const [v, h] of keep) y[v] = Math.max(y[v], h);
    for (const { v, a, b, t } of pairs) {
      const diff = y[a] * (1 - t) + y[b] * t - y[v];
      move(v, diff / 2);
      move(a, (-diff / 2) * (1 - t));
      move(b, (-diff / 2) * t);
    }
  }

  for (const { e, ids } of chains) e.deck = { step: e.len / (ids.length - 1), y: Float32Array.from(ids, (v) => y[v]) };
  carve(data, ground, set);
}

/** The samples near a tunnel, with their heights. */
function overTunnels(data: WorldData, chains: { e: Edge; ids: number[] }[], y: number[]) {
  const REACH = 12; // the road above it, and what lies beside that
  const keep = new Map<number, number>();
  const segs = (data.tunnels ?? []).flatMap(([, , , , p]) => Array.from({ length: p.length / 2 - 1 }, (_v, i) => p.slice(i * 2, i * 2 + 4).map((v) => v / 10)));
  if (segs.length)
    for (const { e, ids } of chains) {
      const step = e.len / (ids.length - 1);
      ids.forEach((v, i) => {
        const [x, z] = pointAlong(e, i * step);
        if (segs.some(([ax, az, bx, bz]) => Math.hypot(x - ax - (bx - ax) * segmentT(x, z, ax, az, bx - ax, bz - az), z - az - (bz - az) * segmentT(x, z, ax, az, bx - ax, bz - az)) < REACH)) keep.set(v, y[v]);
      });
    }
  return keep;
}

const APART = 3; // carriageways this far apart in height pass one above the other, and stay so

/**
 * Where the surfaces of two nearly parallel carriageways overlap: each sample of one, with the stretch of the other
 * (samples a to b, at t along it) it lies beside.
 */
function sideBySide(chains: { e: Edge; ids: number[] }[], y: number[]) {
  const CELL = 24;
  const segs: { e: Edge; a: number; b: number; x: number; z: number; dx: number; dz: number; l: number }[] = [];
  const grid = new Map<string, number[]>();
  for (const { e, ids } of chains) {
    const step = e.len / (ids.length - 1);
    for (let i = 0; i + 1 < ids.length; i++) {
      const [x, z] = pointAlong(e, i * step), [x2, z2] = pointAlong(e, (i + 1) * step);
      const l = Math.hypot(x2 - x, z2 - z);
      if (l < 0.01) continue;
      const key = `${Math.floor((x + x2) / 2 / CELL)},${Math.floor((z + z2) / 2 / CELL)}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key)!.push(segs.length);
      segs.push({ e, a: ids[i], b: ids[i + 1], x, z, dx: (x2 - x) / l, dz: (z2 - z) / l, l });
    }
  }
  const pairs: { v: number; a: number; b: number; t: number }[] = [];
  for (const { e, ids } of chains) {
    const step = e.len / (ids.length - 1);
    ids.forEach((v, i) => {
      const [x, z] = pointAlong(e, i * step), [px, pz] = pointAlong(e, Math.max(0, i * step - 1)), [qx, qz] = pointAlong(e, Math.min(e.len, i * step + 1));
      const len = Math.hypot(qx - px, qz - pz) || 1, hx = (qx - px) / len, hz = (qz - pz) / len;
      const near = new Map<Edge, { d: number; a: number; b: number; t: number }>(); // the closest stretch of each road
      const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
      for (let gx = cx - 1; gx <= cx + 1; gx++)
        for (let gz = cz - 1; gz <= cz + 1; gz++)
          for (const k of grid.get(`${gx},${gz}`) ?? []) {
            const s = segs[k];
            if (s.e === e || s.a === v || s.b === v || Math.abs(hx * s.dx + hz * s.dz) < 0.85) continue;
            const t = ((x - s.x) * s.dx + (z - s.z) * s.dz) / s.l;
            if (t < 0 || t > 1) continue; // abreast of it, not ahead or behind
            const d = Math.abs((x - s.x) * s.dz - (z - s.z) * s.dx);
            if (d < (e.w + s.e.w) / 2 + 0.3 && d < (near.get(s.e)?.d ?? Infinity)) near.set(s.e, { d, a: s.a, b: s.b, t });
          }
      for (const { a, b, t } of near.values()) if (Math.abs(y[a] * (1 - t) + y[b] * t - y[v]) < APART) pairs.push({ v, a, b, t });
    });
  }
  return pairs;
}

const BANK = 1.2; // rise per metre of the sides of a cutting

/**
 * Dig the ground out from over the expressways, in the height grid itself so that everything built afterwards
 * sees the cutting. Other roads that ran where the ground has gone keep their old height and bridge it.
 */
export function carve(data: WorldData, ground: (x: number, z: number) => number, set: Set<Edge>) {
  // heights of the other roads before anything is dug
  const others = data.edges
    .filter((e) => !set.has(e) && !e.deck)
    .map((e) => {
      const count = Math.max(1, Math.ceil(e.len / STEP)), step = e.len / count;
      const at = Array.from({ length: count + 1 }, (_v, i) => pointAlong(e, i * step));
      return { e, step, at, y: Float32Array.from(at, (p) => ground(...p)) };
    });

  const { hx, hz, cell, nx, nz, dem } = data;
  for (const e of set) {
    const flat = e.w / 2 + cell * 1.5; // level floor: wide enough that the grid cannot poke through the road
    for (let s = 0; ; s = Math.min(e.len, s + 2)) {
      const [x, z] = pointAlong(e, s);
      const bed = deckY(e.deck!, s) - 0.4, depth = ground(x, z) - bed;
      if (depth > 0.1) {
        const r = flat + (depth + 8) / BANK;
        for (let j = Math.max(0, Math.ceil((z - r + hz) / cell)); j < nz && -hz + j * cell <= z + r; j++)
          for (let i = Math.max(0, Math.ceil((x - r + hx) / cell)); i < nx && -hx + i * cell <= x + r; i++) {
            const d = Math.hypot(-hx + i * cell - x, -hz + j * cell - z);
            const h = Math.max(0, Math.round((bed + Math.max(0, d - flat) * BANK) * 100));
            if (h < dem[j * nx + i]) dem[j * nx + i] = h;
          }
      }
      if (s >= e.len) break;
    }
  }

  for (const { e, step, at, y } of others) {
    if (!at.some((p, i) => y[i] - ground(...p) > 0.6)) continue;
    e.deck = { step, y };
    e.bridge ||= 1;
  }
}
