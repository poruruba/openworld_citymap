/**
 * Green signs over the expressways before they part, saying where each side leads. The forks are those of the map's
 * own roads (edited ones too); the destinations and names are looked up in maps/<id>/forks.json by place
 * (see tools/fetch_forks.py). For looks only: nothing here collides.
 */
import * as THREE from '../engine';
import { mergeGeometries } from '../engine';
import type { City } from './City';
import { deckAt } from './decks';
import { canvasTexture } from './meshes';
import { segmentT } from '../segment';
import type { Edge, WorldData } from './WorldData';

const BEFORE = 70; // metres from the sign to where the roads part
const FOLLOW = 900; // how far a side is followed to learn where it leads
const CLEAR = 5.2; // from the road to the underside of the sign
const HIGH = 2.8; // of the sign

/** Where one side of a fork leads. */
interface Side { text: string; lateral: number }

/** The point and the direction `s` metres along a road. */
function along(e: Edge, s: number) {
  const p = e.pts;
  let run = 0;
  for (let i = 0; ; i += 2) {
    const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz);
    if (run + l >= s || i + 4 >= p.length) {
      const t = l ? Math.min(1, Math.max(0, (s - run) / l)) : 0;
      return { x: p[i] + dx * t, z: p[i + 1] + dz * t, dx: dx / (l || 1), dz: dz / (l || 1) };
    }
    run += l;
  }
}

export function buildForks(data: WorldData, city: City) {
  const group = new THREE.Group();
  if (!data.forks?.ways.length) return group;
  const { ways, junctions } = data.forks;

  /** The mapped expressway way running at (x, z) in the direction (dx, dz). */
  const mapped = (x: number, z: number, dx: number, dz: number) => {
    let best: [string, string] | null = null, near = 8;
    for (const [destination, name, p] of ways)
      for (let i = 0; i + 3 < p.length; i += 2) {
        const sx = p[i + 2] - p[i], sz = p[i + 3] - p[i + 1], t = segmentT(x, z, p[i], p[i + 1], sx, sz);
        const d = Math.hypot(x - p[i] - sx * t, z - p[i + 1] - sz * t);
        if (d < near && sx * dx + sz * dz > 0.7 * Math.hypot(sx, sz)) (near = d), (best = [destination, name]);
      }
    return best;
  };

  const into = new Map<number, Edge[]>(), from = new Map<number, Edge[]>();
  const file = (m: Map<number, Edge[]>, n: number, e: Edge) => (m.get(n) ?? m.set(n, []).get(n)!).push(e);
  for (const e of data.edges)
    if (e.car && e.oneway) {
      file(into, e.b, e);
      file(from, e.a, e);
    }

  /** The road that carries straightest on from the end of `e` (or, going back, leads straightest into its start). */
  const next = (e: Edge, back: boolean) => {
    const here = along(e, back ? 0 : e.len);
    let best: Edge | null = null, straight = -1;
    for (const o of (back ? into.get(e.a) : from.get(e.b)) ?? []) {
      const there = along(o, back ? o.len : 0), dot = here.dx * there.dx + here.dz * there.dz;
      if (dot > straight) (straight = dot), (best = o);
    }
    return best;
  };

  /** What to write for the side of a fork that starts with `first`: its destination, or else the road it joins. */
  const leadsTo = (first: Edge) => {
    const seen = new Set<Edge>();
    let name = '', gone = 0;
    for (let e: Edge | null = first; e && !seen.has(e) && gone < FOLLOW; e = next(e, false)) {
      seen.add(e);
      // down on an ordinary road: this side was the way out
      if (!e.motorway) return '出口';
      for (let s = Math.min(15, e.len / 2); s < e.len; s += 40) {
        const q = along(e, s), way = mapped(q.x, q.z, q.dx, q.dz);
        if (way?.[0]) return way[0].split(';').slice(0, 3).join('・');
        name ||= way?.[1] ?? '';
      }
      if (name) return name;
      gone += e.len;
    }
    return name;
  };

  const signs: { x: number; z: number }[] = [];
  const posts: THREE.BufferGeometry[] = [], backs: THREE.BufferGeometry[] = [];
  const steel = new THREE.MeshStandardMaterial({ color: 0x9a9ea3, roughness: 0.7 });
  for (const [node, ins] of into) {
    const outs = (from.get(node) ?? []).filter((e) => e.len > 1);
    const road = ins.find((e) => e.motorway);
    if (!road || outs.length < 2 || !outs.some((e) => e.motorway)) continue;

    // back from the fork along the road that leads to it
    let e = road, left = BEFORE;
    const seen = new Set<Edge>([e]);
    while (left > e.len) {
      const o = next(e, true);
      if (!o || !o.motorway || seen.has(o)) break;
      left -= e.len;
      seen.add((e = o));
    }
    const s = Math.max(0, e.len - left), at = along(e, s);
    if (e.tunnel || Math.abs(at.x) > data.hx - 10 || Math.abs(at.z) > data.hz - 10) continue;
    if (signs.some((q) => Math.hypot(q.x - at.x, q.z - at.z) < 25)) continue;

    const rx = -at.dz, rz = at.dx; // to the right of the way we go
    const sides: Side[] = outs.map((o) => {
      const q = along(o, Math.min(o.len, 45)), start = along(o, 0);
      return { text: leadsTo(o), lateral: (q.x - start.x) * rx + (q.z - start.z) * rz };
    });
    sides.sort((a, b) => a.lateral - b.lateral);
    // nothing to tell the sides apart by: no sign
    if (new Set(sides.map((q) => q.text)).size < 2) continue;

    const end = along(e, e.len);
    const junction = junctions.find(([x, z]) => Math.hypot(x - end.x, z - end.z) < 40)?.[2] ?? '';
    const y = city.roadHeight(at.x, at.z, deckAt(e, at.x, at.z));
    const width = Math.min(13, Math.max(8, e.w + 1)), half = Math.max(e.w / 2 + 0.6, width / 2);
    const yaw = Math.atan2(at.dx, at.dz);
    signs.push(at);

    const map = canvasTexture(512, (ctx, size) => {
      const W = width * 100, H = HIGH * 100;
      ctx.scale(size / W, size / H); // letters keep their shape on a wide sign
      ctx.fillStyle = '#0b6b3a';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 8;
      ctx.strokeRect(8, 8, W - 16, H - 16);
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const write = (text: string, x: number, y: number, px: number, room: number) => {
        ctx.font = `bold ${px}px "Yu Gothic UI", Meiryo, sans-serif`;
        ctx.fillText(text, x, y, room);
      };
      const top = junction ? 70 : 0;
      if (junction) {
        write(junction, W / 2, 48, 56, W - 60);
        ctx.fillRect(24, 84, W - 48, 4);
      }
      const column = W / sides.length, middle = (top + H) / 2;
      sides.forEach((side, i) => {
        const x = column * (i + 0.5);
        // what has no name at an interchange is the way out of it
        const text = side.text || (/(IC|ＩＣ|インター|出口|出入口)$/.test(junction) ? '出口' : 'この先');
        // a name with a part in brackets goes on two lines
        const [main, more] = text.split(/(?=（)/);
        write(main, x, middle - (more ? 65 : 40), 70, column - 40);
        if (more) write(more, x, middle - 8, 46, column - 40);
        // an arrow for the side it is on
        const turn = i === 0 ? -1 : i === sides.length - 1 ? 1 : 0;
        write(turn < 0 ? '↖' : turn > 0 ? '↗' : '↑', x, middle + 55, 90, column);
        if (i) ctx.fillRect(column * i - 2, top + 30, 4, H - top - 50);
      });
    });

    const place = (g: THREE.BufferGeometry, across: number, height: number, ahead: number) => {
      g.rotateY(yaw);
      g.translate(at.x + rx * across + at.dx * ahead, height, at.z + rz * across + at.dz * ahead);
      return g;
    };
    const middle = y + CLEAR + HIGH / 2;
    // facing those who come: a plane looks along +z, and the road runs that way
    const face = new THREE.PlaneGeometry(width, HIGH).toNonIndexed();
    face.rotateY(Math.PI);
    const mesh = new THREE.Mesh(place(face, 0, middle, -0.12), new THREE.MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.25, roughness: 0.6 }));
    mesh.receiveShadow = true;
    mesh.name = [junction, ...sides.map((q) => q.text)].join(' | '); // for checking
    group.add(mesh);
    backs.push(place(new THREE.BoxGeometry(width + 0.2, HIGH + 0.2, 0.18).toNonIndexed(), 0, middle, 0));
    posts.push(place(new THREE.BoxGeometry(half * 2, 0.25, 0.25).toNonIndexed(), 0, y + CLEAR + HIGH + 0.2, 0.15));
    for (const side of [-1, 1]) {
      const across = side * half, x = at.x + rx * across, z = at.z + rz * across;
      // no post in the middle of another road
      const hit = city.nearestRoad(x, z, (o) => o.car, 12);
      if (hit && hit.dist < hit.edge.w / 2 - 0.3 && Math.abs(city.roadHeight(x, z, y) - y) < 3) continue;
      const height = CLEAR + HIGH + 0.8;
      posts.push(place(new THREE.BoxGeometry(0.35, height, 0.35).toNonIndexed(), across, y + height / 2 - 0.5, 0.15));
    }
  }

  for (const [geometry, material] of [[posts, steel], [backs, steel]] as const) {
    if (!geometry.length) continue;
    const mesh = new THREE.Mesh(mergeGeometries(geometry), material);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}
