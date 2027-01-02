/**
 * Road tunnels (tunnels.json, see tools/fetch_tunnels.py). They are added to the road network only after the heights of
 * everything else are settled (decks.ts), so those rules never see them: each runs from the height of the road at one
 * mouth to that at the other. Then the ground is opened where the bore passes through it, and the inside is built.
 * The idea of opening the ground and painting the light on the lining comes from the sister project railway-map.
 */
import * as THREE from '../engine';
import type { CollisionWorld } from './Collision';
import { carve, deckY, pointAlong } from './decks';
import { canvasTexture, GeoBuilder } from './meshes';
import { terrainHeight, type Edge, type WorldData } from './WorldData';
import { segmentT } from '../segment';

export type RawTunnel = [number, number, number, string, number[]]; // class, width x 10, one way, name, points in dm

const HEIGHT = 4.8; // of the bore above the road
const COVER = 6; // the depth a road keeps under flat ground
const GRADE = 0.08; // how fast it goes down to that from a mouth
const STEEP = 0.1; // no road in a tunnel is steeper, unless its two ends call for it
const NEEDS = 4.5; // a way with less ground than this over it everywhere is left an ordinary road
const STEP = 3;
const APPROACH = 60; // metres of road before a mouth that are laid in one even grade
const MOUTH_GRADE = 0.02; // a mouth stands about level with the road coming to it, however the hill rises there
const WALL_OUT = 0.35; // how far outside the kerbs the walls stand
const WING = 2.2; // how far the face of a mouth reaches beside it

/** A short straight piece of a tunnel, as looked up by place. */
interface Piece { e: Edge; ax: number; az: number; dx: number; dz: number; len: number; y0: number; y1: number }

export class Tunnels {
  private grid = new Map<number, Piece[]>();
  readonly pieces: Piece[] = [];

  constructor(private data: WorldData, readonly edges: Edge[]) {
    for (const e of edges) {
      const p = e.pts;
      for (let i = 0, run = 0; i + 2 < p.length; i += 2) {
        const sx = p[i + 2] - p[i], sz = p[i + 3] - p[i + 1], len = Math.hypot(sx, sz);
        if (len < 0.01) continue;
        const n = Math.ceil(len / STEP);
        for (let k = 0; k < n; k++) {
          const piece: Piece = {
            e, ax: p[i] + (sx * k) / n, az: p[i + 1] + (sz * k) / n, dx: sx / len, dz: sz / len, len: len / n,
            y0: deckY(e.deck!, run + (len * k) / n), y1: deckY(e.deck!, run + (len * (k + 1)) / n),
          };
          this.pieces.push(piece);
          const key = this.key(piece.ax, piece.az);
          if (!this.grid.has(key)) this.grid.set(key, []);
          this.grid.get(key)!.push(piece);
        }
        run += len;
      }
    }
  }

  private key(x: number, z: number) {
    return (Math.floor(x / 20) + 512) * 1024 + Math.floor(z / 20) + 512;
  }

  /** The tunnel pieces around (x, z), with how far to the side and at what height the road is there. */
  *around(x: number, z: number) {
    const cx = Math.floor(x / 20), cz = Math.floor(z / 20);
    for (let i = cx - 1; i <= cx + 1; i++)
      for (let j = cz - 1; j <= cz + 1; j++)
        for (const q of this.grid.get((i + 512) * 1024 + j + 512) ?? []) {
          const t = segmentT(x, z, q.ax, q.az, q.dx * q.len, q.dz * q.len);
          const nx = q.ax + q.dx * q.len * t, nz = q.az + q.dz * q.len * t;
          yield { piece: q, d: Math.hypot(x - nx, z - nz), y: q.y0 + (q.y1 - q.y0) * t, nx, nz };
        }
  }

  /** Whatever stands on the ground over a tunnel stops at its roof, not down in it. */
  roofOver(collision: CollisionWorld) {
    for (const q of this.pieces) collision.lift(q.ax, q.az, q.e.w / 2 + 1, Math.max(q.y0, q.y1) + HEIGHT);
  }

  /**
   * Where a camera that wants to be at (x, y, z) may go, when what it looks at (at `focus`) is under ground in a
   * tunnel: inside the walls, the floor and the roof of the bore. Null out in the open.
   */
  confine(focus: { x: number; y: number; z: number }, x: number, y: number, z: number) {
    let inside = false;
    for (const q of this.around(focus.x, focus.z))
      if (q.d < q.piece.e.w / 2 + 1 && focus.y > q.y - 1 && focus.y < q.y + HEIGHT && terrainHeight(this.data, focus.x, focus.z) - q.y > 3) inside = true;
    if (!inside) return null;
    let best: { d: number; y: number; nx: number; nz: number; half: number } | null = null;
    for (const q of this.around(x, z))
      if (Math.abs(focus.y - q.y) < HEIGHT + 2 && (!best || q.d < best.d)) best = { d: q.d, y: q.y, nx: q.nx, nz: q.nz, half: q.piece.e.w / 2 };
    if (!best) return null;
    const room = best.half - 0.2, k = best.d > room ? room / best.d : 1;
    return { x: best.nx + (x - best.nx) * k, y: Math.min(Math.max(y, best.y + 0.5), best.y + HEIGHT - 0.5), z: best.nz + (z - best.nz) * k };
  }
}

/**
 * A road on the ground takes every bump and cross slope of the hillside it climbs to a mouth on. Lay the last stretch
 * of each in one even grade instead, level across, and dig the ground out where it stands above that. Changes the
 * height of the mouths in `fixed` to match. Roads that have a height of their own already are left alone.
 */
function gradeApproaches(data: WorldData, ground: (x: number, z: number) => number, fixed: Map<number, number>) {
  const cars = (n: number) => data.adj[n].map((id) => data.edges[id]).filter((e) => e.car);
  const paths: { path: { e: Edge; node: number; d: number }[]; mouth: number; span: number; top: number; end: number }[] = [];
  for (const n of fixed.keys()) {
    const path: { e: Edge; node: number; d: number }[] = [];
    let node = n, length = 0;
    // as far as the road goes on by itself: a junction on the way stays where it is
    for (let next = cars(n); next.length === 1 && !next[0].deck && !path.some((p) => p.e === next[0]) && length < APPROACH; ) {
      const e = next[0];
      path.push({ e, node, d: length });
      length += e.len;
      node = e.a === node ? e.b : e.a;
      next = cars(node).filter((o) => o !== e);
    }
    const span = Math.min(APPROACH, length);
    if (span < 8) continue;
    const last = path.find((p) => p.d + p.e.len >= span - 0.01)!;
    const foot = ground(...pointAlong(last.e, last.node === last.e.a ? span - last.d : last.e.len - (span - last.d)));
    const top = Math.min(Math.max(fixed.get(n)!, foot - MOUTH_GRADE * span), foot + MOUTH_GRADE * span);
    paths.push({ path, mouth: n, span, top, end: foot });
  }
  // every height is taken from the ground as it was before any of it is dug
  const graded = new Set<Edge>();
  for (const { path, mouth, span, top, end } of paths) {
    fixed.set(mouth, top);
    for (const { e, node, d } of path) {
      const count = Math.max(1, Math.ceil(e.len / STEP)), step = e.len / count;
      const y = Float32Array.from({ length: count + 1 }, (_v, i) => {
        const along = d + (node === e.a ? i * step : e.len - i * step);
        const g = e.deck ? deckY(e.deck, i * step) : ground(...pointAlong(e, i * step)); // shared with another mouth
        return along < span ? top + ((end - top) * along) / span : g;
      });
      e.deck = { step, y };
      e.bridge ||= 1;
      graded.add(e);
    }
  }
  if (graded.size) carve(data, ground, graded);
}

/** Add the tunnels of the map to its road network, at their heights. */
export function addTunnels(data: WorldData, raw: RawTunnel[]): Tunnels | null {
  if (!raw.length) return null;
  const ground = (x: number, z: number) => terrainHeight(data, x, z);
  const nodes = Array.from(data.nodes), surface = data.edges.length;
  const nodeAt = (x: number, z: number) => {
    for (let n = 0; n < nodes.length / 2; n++) if (Math.abs(nodes[n * 2] - x) < 1.5 && Math.abs(nodes[n * 2 + 1] - z) < 1.5) return n;
    nodes.push(x, z);
    data.adj.push([]);
    return nodes.length / 2 - 1;
  };

  const found = raw.map(([cls, width, oneway, , points]) => {
    const pts = Float32Array.from(points, (v) => v / 10);
    let len = 0;
    for (let i = 2; i < pts.length; i += 2) len += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
    const motorway = cls === 7;
    return {
      a: nodeAt(pts[0], pts[1]), b: nodeAt(pts[pts.length - 2], pts[pts.length - 1]), k: motorway ? 0 : cls, motorway,
      lanes: 0, w: width / 10, car: true, ai: cls !== 4, oneway: !!oneway, bridge: 0, pts, len,
    } as Omit<Edge, 'id'>;
  });
  data.nodes = Float32Array.from(nodes);

  // the mouths: where a road on the surface arrives (at its height there), or a dead end inside the map
  const links = new Map<number, typeof found>();
  for (const e of found)
    for (const n of new Set([e.a, e.b])) {
      if (!links.has(n)) links.set(n, []);
      links.get(n)!.push(e);
    }
  const at = (n: number) => [data.nodes[n * 2], data.nodes[n * 2 + 1]] as const;
  const fixed = new Map<number, number>();
  for (const [n, es] of links) {
    const road = data.adj[n].map((id) => data.edges[id]).find((e) => e.car);
    if (road) fixed.set(n, road.deck ? road.deck.y[road.a === n ? 0 : road.deck.y.length - 1] : ground(...at(n)));
    else if (es.length === 1 && Math.abs(at(n)[0]) < data.hx - 6 && Math.abs(at(n)[1]) < data.hz - 6) fixed.set(n, ground(...at(n)));
  }

  gradeApproaches(data, ground, fixed);

  // the heights of the other nodes, between those of the mouths; and how far each is from one
  const mean = fixed.size ? [...fixed.values()].reduce((s, v) => s + v, 0) / fixed.size : 0;
  const level = new Map<number, number>([...links.keys()].map((n) => [n, fixed.get(n) ?? (fixed.size ? mean : ground(...at(n)) - COVER)]));
  for (let pass = 0; pass < 500; pass++)
    for (const [n, es] of links) {
      if (fixed.has(n)) continue;
      let sum = 0, weight = 0;
      for (const e of es) {
        const w = 1 / Math.max(1, e.len);
        sum += level.get(e.a === n ? e.b : e.a)! * w;
        weight += w;
      }
      level.set(n, sum / weight);
    }
  const from = new Map<number, number>([...fixed.keys()].map((n) => [n, 0]));
  for (let changed = true; changed; ) {
    changed = false;
    for (const e of found)
      for (const [a, b] of [[e.a, e.b], [e.b, e.a]]) {
        const v = (from.get(a) ?? Infinity) + e.len;
        if (v < (from.get(b) ?? Infinity) - 0.01) {
          from.set(b, v);
          changed = true;
        }
      }
  }

  // each node's height: on the straight line, held down under the ground away from the mouths
  const nodeY = (n: number) => fixed.get(n) ?? Math.min(level.get(n)!, Math.max(ground(...at(n)) - COVER, level.get(n)! - GRADE * (from.get(n) ?? Infinity)));

  // each piece: the same from node to node, then eased so that it does not follow the hill's steep sides
  const cover = new Map<(typeof found)[number], number>();
  for (const e of found) {
    const count = Math.max(1, Math.ceil(e.len / STEP)), step = e.len / count, p = e.pts;
    let seg = 0, before = 0, deepest = 0;
    const over: number[] = [];
    const y = Float32Array.from({ length: count + 1 }, (_v, i) => {
      const s = i * step;
      let len = Math.hypot(p[seg + 2] - p[seg], p[seg + 3] - p[seg + 1]);
      while (s > before + len && seg + 4 < p.length) {
        before += len;
        seg += 2;
        len = Math.hypot(p[seg + 2] - p[seg], p[seg + 3] - p[seg + 1]);
      }
      const t = len ? Math.min(1, (s - before) / len) : 0;
      const g = ground(p[seg] + (p[seg + 2] - p[seg]) * t, p[seg + 1] + (p[seg + 3] - p[seg + 1]) * t);
      const line = level.get(e.a)! + (level.get(e.b)! - level.get(e.a)!) * (s / (e.len || 1));
      const d = Math.min((from.get(e.a) ?? Infinity) + s, (from.get(e.b) ?? Infinity) + e.len - s);
      over.push(g);
      return Math.min(line, Math.max(g - COVER, line - GRADE * d));
    });
    y[0] = nodeY(e.a);
    y[count] = nodeY(e.b);
    // only ever lowered, so it stays covered; never so far that an end could not be reached
    const steep = Math.max(STEEP, Math.abs(y[count] - y[0]) / (e.len || 1));
    for (let i = 1; i < count; i++) y[i] = Math.max(Math.min(y[i], y[i - 1] + steep * step), y[0] - steep * i * step, y[count] - steep * (count - i) * step);
    for (let i = count - 1; i > 0; i--) y[i] = Math.max(Math.min(y[i], y[i + 1] + steep * step), y[0] - steep * i * step, y[count] - steep * (count - i) * step);
    for (let i = 0; i <= count; i++) deepest = Math.max(deepest, over[i] - y[i]);
    e.deck = { step, y };
    cover.set(e, deepest);
  }

  // joined pieces are one tunnel; one with next to nothing over it anywhere stays an ordinary road on the ground
  const left = new Set(found), tunnels: Edge[] = [];
  for (const first of found) {
    if (!left.delete(first)) continue;
    const group = [first];
    for (const e of group)
      for (const n of [e.a, e.b]) for (const o of links.get(n)!) if (left.delete(o)) group.push(o);
    const under = Math.max(...group.map((e) => cover.get(e)!)) >= NEEDS;
    for (const piece of group) {
      const e: Edge = { ...piece, id: data.edges.length };
      if (under) {
        e.tunnel = true;
        e.bridge = 1; // for what only asks whether to put things beside it
        tunnels.push(e);
      } else delete e.deck;
      data.edges.push(e);
      data.adj[e.a].push(e.id);
      if (e.b !== e.a) data.adj[e.b].push(e.id);
    }
  }
  return data.edges.length > surface ? new Tunnels(data, tunnels) : null;
}

/** The inside of a tunnel as it is seen, lamps and their light included: 12 m along the canvas, no sun reaches it. */
const lining = (part: 'wall' | 'roof') =>
  canvasTexture(256, (g, s) => {
    let seed = part === 'wall' ? 3 : 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    g.fillStyle = '#56544e';
    g.fillRect(0, 0, s, s);
    for (let k = 0; k < 5000; k++) {
      g.fillStyle = rnd() < 0.5 ? `rgba(0,0,0,${rnd() * 0.16})` : `rgba(255,245,225,${rnd() * 0.07})`;
      g.fillRect(rnd() * s, rnd() * s, 3, 3);
    }
    g.fillStyle = 'rgba(20,18,16,0.55)';
    for (let y = 0; y < s; y += 64) g.fillRect(0, y, s, 2);
    const glow = (x: number, y: number, r: number, strength: number) => {
      const light = g.createRadialGradient(x, y, 0, x, y, r);
      light.addColorStop(0, `rgba(255,214,140,${strength})`);
      light.addColorStop(1, 'rgba(255,214,140,0)');
      g.fillStyle = light;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    };
    if (part === 'roof') {
      glow(0, s / 2, 120, 0.25);
      glow(s, s / 2, 120, 0.25);
      return;
    }
    // u runs from the floor (0) up: grime low down, a pale band, and a lamp near the top
    g.fillStyle = 'rgba(12,10,8,0.5)';
    g.fillRect(0, 0, 40, s);
    g.fillStyle = '#c9c5b4';
    g.fillRect(58, 0, 34, s);
    glow(200, s / 2, 130, 0.8);
    g.fillStyle = '#fff2c8';
    g.fillRect(195, s / 2 - 24, 12, 48);
  });

/**
 * Cut the ground open where a bore passes through it. The ground's squares are much wider than a tunnel mouth, so the
 * triangles in the way are cut into small ones, those inside the bore are left out, and the corners along the edge of
 * the opening are moved onto the line of the walls, so that the edge is straight rather than a row of teeth.
 */
function openGround(geo: THREE.BufferGeometry, tunnels: Tunnels) {
  const names = ['position', 'normal', 'uv', 'uv1'] as const;
  const attrs = names.map((n) => geo.getAttribute(n)!);
  const out = attrs.map((a) => Array.from(a.array as Float32Array));
  const idx = geo.getIndex()!.array as Uint32Array, I: number[] = [];
  const pos = attrs[0].array as Float32Array;
  const CUT = 10, SNAP = 1.6; // small triangles to a side, and how far a corner may be moved to the wall
  /** The bore that (x, y, z) is inside: how deep, and the way out to its nearer wall. */
  const inside = (x: number, y: number, z: number) => {
    let best: { depth: number; ox: number; oz: number } | null = null;
    for (const q of tunnels.around(x, z)) {
      const depth = q.piece.e.w / 2 + WALL_OUT - q.d;
      if (depth <= 0.01 || y <= q.y - 0.6 || y >= q.y + HEIGHT || (best && depth <= best.depth)) continue;
      // straight across from the middle of the road; a point right on it goes to one side
      let ox = x - q.nx, oz = z - q.nz;
      const l = Math.hypot(ox, oz);
      if (l < 0.01) (ox = q.piece.dz), (oz = -q.piece.dx);
      else (ox /= l), (oz /= l);
      best = { depth, ox, oz };
    }
    return best;
  };
  for (let t = 0; t < idx.length; t += 3) {
    const corner = [idx[t], idx[t + 1], idx[t + 2]];
    const mix = (k: number, u: number, v: number) => {
      const a = attrs[k].array as Float32Array, n = attrs[k].itemSize;
      return Array.from({ length: n }, (_v, m) => a[corner[0] * n + m] * (1 - u - v) + a[corner[1] * n + m] * u + a[corner[2] * n + m] * v);
    };
    // quickly past the triangles with no tunnel near them
    let near = false;
    const mx = (pos[corner[0] * 3] + pos[corner[1] * 3] + pos[corner[2] * 3]) / 3, mz = (pos[corner[0] * 3 + 2] + pos[corner[1] * 3 + 2] + pos[corner[2] * 3 + 2]) / 3;
    const low = Math.min(...corner.map((c) => pos[c * 3 + 1])), high = Math.max(...corner.map((c) => pos[c * 3 + 1]));
    for (const q of tunnels.around(mx, mz)) if (q.d < q.piece.e.w / 2 + 12 && high > q.y - 0.6 && low < q.y + HEIGHT) { near = true; break; }
    const small: { uv: number[]; at: number[] }[][] = [];
    let changed = false;
    if (near)
      for (let i = 0; i < CUT; i++)
        for (let j = 0; i + j < CUT; j++) {
          const tris = [[[i, j], [i + 1, j], [i, j + 1]], ...(i + j < CUT - 1 ? [[[i + 1, j], [i + 1, j + 1], [i, j + 1]]] : [])];
          for (const tri of tris) {
            const corners = tri.map(([u, v]) => {
              const uv = [u / CUT, v / CUT], at = mix(0, uv[0], uv[1]);
              return { uv, at, in: inside(at[0], at[1], at[2]) };
            });
            const centre = [0, 1, 2].map((m) => (corners[0].at[m] + corners[1].at[m] + corners[2].at[m]) / 3);
            const within = corners.filter((c) => c.in);
            // well inside, or wholly: gone. Across the edge: kept, its corners brought out to the wall
            const deep = within.some((c) => c.in!.depth > SNAP);
            if (within.length === 3 || (deep && inside(centre[0], centre[1], centre[2]))) {
              changed = true;
              continue;
            }
            for (const c of within)
              if (c.in!.depth <= SNAP) {
                c.at[0] += c.in!.ox * c.in!.depth;
                c.at[2] += c.in!.oz * c.in!.depth;
                changed = true;
              }
            small.push(corners);
          }
        }
    if (!changed) {
      I.push(...corner);
      continue;
    }
    for (const tri of small)
      for (const c of tri) {
        I.push(out[0].length / 3);
        out[0].push(...c.at);
        for (let k = 1; k < names.length; k++) out[k].push(...mix(k, c.uv[0], c.uv[1]));
      }
  }
  names.forEach((n, k) => geo.setAttribute(n, new THREE.BufferAttribute(new Float32Array(out[k]), attrs[k].itemSize)));
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(I), 1));
}

/** Open the ground and build the inside of every tunnel, with walls that stop cars. */
export function buildTunnels(
  tunnels: Tunnels, data: WorldData, terrain: THREE.BufferGeometry, collision: CollisionWorld, group: THREE.Group,
  /** The surface of a road passing over (x, z) above a tunnel's road at height y; null if there is none. */
  over: (x: number, z: number, y: number) => number | null,
) {
  openGround(terrain, tunnels);
  const ground = (x: number, z: number) => terrainHeight(data, x, z);
  const white = new THREE.Color(1, 1, 1);
  const wall = new GeoBuilder(), roof = new GeoBuilder(), open = new GeoBuilder(), floor = new GeoBuilder();
  type P = [number, number, number];
  const quad = (b: GeoBuilder, p: [P, P, P, P], uv: [number, number][]) => {
    const i = p.map((v, k) => b.vert(v[0], v[1], v[2], 0, 1, 0, uv[k][0], uv[k][1], white));
    b.quad(i[0], i[1], i[2], i[3]);
  };

  tunnels.roofOver(collision);

  /** Whether (x, z) at height y is within another tunnel's road: no wall may be put there. */
  const inTheWay = (x: number, z: number, y: number, own: Edge) => {
    for (const q of tunnels.around(x, z)) if (q.piece.e !== own && q.d < q.piece.e.w / 2 - 0.2 && Math.abs(q.y - y) < 2.5) return true;
    return false;
  };

  for (const e of tunnels.edges) {
    const p = e.pts;
    const at: { x: number; z: number; s: number; ox: number; oz: number }[] = [];
    let run = 0, last: [number, number] | null = null;
    for (let i = 0; i + 2 < p.length; i += 2) {
      const sx = p[i + 2] - p[i], sz = p[i + 3] - p[i + 1], len = Math.hypot(sx, sz);
      if (len < 0.01) continue;
      const ox = sz / len, oz = -sx / len, n = Math.ceil(len / STEP);
      if (last) {
        const k = at[at.length - 1], d = Math.max(0.4, 1 + last[0] * ox + last[1] * oz);
        k.ox = (last[0] + ox) / d;
        k.oz = (last[1] + oz) / d;
      } else at.push({ x: p[i], z: p[i + 1], s: 0, ox, oz });
      for (let k = 1; k <= n; k++) at.push({ x: p[i] + (sx * k) / n, z: p[i + 1] + (sz * k) / n, s: run + (len * k) / n, ox, oz });
      last = [ox, oz];
      run += len;
    }
    const half = e.w / 2 + WALL_OUT;
    const y = at.map((q) => deckY(e.deck!, q.s));
    // how high the bore may stand: an underpass just below a road must stay under that road's surface
    const passed = at.map((q, i) => Math.min(...[-half, 0, half].map((o) => over(q.x + q.ox * o, q.z + q.oz * o, y[i]) ?? Infinity)));
    const high = y.map((h, i) => Math.min(HEIGHT, passed[i] - h - 0.35));
    // under a roof where the ground is over the whole bore; an open cutting where it is not
    const buried = (k: number) => k >= 0 && k < at.length - 1 && [k, k + 1].every((i) => ground(at[i].x, at[i].z) - y[i] > HEIGHT + 0.6);
    // and the roof comes out a little way from the hill, over the ragged edge of the opened ground
    const covered = (k: number) => k >= 0 && k < at.length - 1 && [-2, -1, 0, 1, 2].some((d) => buried(k + d));
    for (let k = 0; k < at.length - 1; k++) {
      const u = at[k], v = at[k + 1];
      const point = (q: typeof u, h: number, o: number): P => [q.x + q.ox * o, h, q.z + q.oz * o];
      const along = [u.s / 12, v.s / 12];
      const roofed = covered(k);
      quad(floor, [point(u, y[k] - 0.08, half), point(v, y[k + 1] - 0.08, half), point(v, y[k + 1] - 0.08, -half), point(u, y[k] - 0.08, -half)], [[0, 0], [0, 1], [1, 1], [1, 0]]);
      if (roofed) quad(roof, [point(u, y[k] + high[k], half), point(v, y[k + 1] + high[k + 1], half), point(v, y[k + 1] + high[k + 1], -half), point(u, y[k] + high[k], -half)], [[0, along[0]], [0, along[1]], [1, along[1]], [1, along[0]]]);
      // the top and, below, the outsides of the part that stands out in the open
      const bare = roofed && !buried(k) && passed[k] === Infinity && passed[k + 1] === Infinity;
      if (bare) quad(open, [point(u, y[k] + HEIGHT + 0.3, half + 0.3), point(v, y[k + 1] + HEIGHT + 0.3, half + 0.3), point(v, y[k + 1] + HEIGHT + 0.3, -half - 0.3), point(u, y[k] + HEIGHT + 0.3, -half - 0.3)], [[0, 0], [0, 1], [1, 1], [1, 0]]);
      for (const side of [1, -1]) {
        const o = half * side;
        const outer = (half + 0.3) * side;
        if (bare && !inTheWay(u.x + u.ox * outer, u.z + u.oz * outer, y[k], e))
          quad(open, [point(u, y[k] - 0.3, outer), point(v, y[k + 1] - 0.3, outer), point(v, y[k + 1] + HEIGHT + 0.3, outer), point(u, y[k] + HEIGHT + 0.3, outer)], [[0, 0], [0, 1], [1, 1], [1, 0]]);
        if (inTheWay(u.x + u.ox * o, u.z + u.oz * o, y[k], e) || inTheWay(v.x + v.ox * o, v.z + v.oz * o, y[k + 1], e)) continue;
        // in the open the wall only holds back the ground
        const top = (i: number, q: typeof u) => (roofed ? y[i] + high[i] : Math.min(y[i] + high[i], Math.max(y[i] + 0.7, ground(q.x + q.ox * o, q.z + q.oz * o) + 0.4)));
        const t0 = top(k, u), t1 = top(k + 1, v);
        quad(roofed ? wall : open, [point(u, y[k] - 0.3, o), point(v, y[k + 1] - 0.3, o), point(v, t1, o), point(u, t0, o)], [[0, along[0]], [0, along[1]], [1, along[1]], [1, along[0]]]);
        const ring = [point(u, 0, o), point(v, 0, o), point(v, 0, o + 0.3 * side), point(u, 0, o + 0.3 * side)].flatMap((q) => [q[0], q[2]]);
        let area = 0;
        for (let q = 0, j = 6; q < 8; j = q, q += 2) area += ring[j] * ring[q + 1] - ring[q] * ring[j + 1];
        if (area < 0) ring.splice(0, 8, ring[6], ring[7], ring[4], ring[5], ring[2], ring[3], ring[0], ring[1]);
        collision.addPoly(ring, Math.max(y[k] + high[k], y[k + 1] + high[k + 1]), Math.min(y[k], y[k + 1]) - 0.5);
      }
      // the face round a mouth, which hides the ragged edge of the opened ground
      if (k === 0 || covered(k) === covered(k - 1)) continue;
      const face = (o0: number, o1: number, h0: number, h1: number) =>
        quad(open, [point(u, h0, o0), point(u, h0, o1), point(u, h1, o1), point(u, h1, o0)], [[0, 0], [1, 0], [1, 1], [0, 1]]);
      // over the roof, where it is in no one's way; and beside the mouth, unless another road runs there
      if (passed[k] === Infinity) face(-half - WING, half + WING, y[k] + HEIGHT, y[k] + HEIGHT + 2.4);
      for (const side of [1, -1])
        if (![1, WING / 2 + 0.5, WING].some((o) => inTheWay(u.x + u.ox * (half + o) * side, u.z + u.oz * (half + o) * side, y[k], e)))
          face(half * side, (half + WING) * side, y[k] - 0.3, y[k] + high[k]);
    }
  }

  const lit = (map: THREE.Texture) => new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: map, roughness: 1, side: THREE.DoubleSide });
  const meshes: [GeoBuilder, THREE.Material][] = [
    [wall, lit(lining('wall'))],
    [roof, lit(lining('roof'))],
    [open, new THREE.MeshStandardMaterial({ color: 0x9a9c9e, roughness: 0.95, side: THREE.DoubleSide })],
    [floor, new THREE.MeshStandardMaterial({ color: 0x34363a, roughness: 1, side: THREE.DoubleSide })],
  ];
  for (const [shape, material] of meshes) {
    if (!shape.idx.length) continue;
    const geometry = shape.build();
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
}
