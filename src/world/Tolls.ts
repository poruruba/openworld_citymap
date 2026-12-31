/**
 * Toll gates on the expressways at their mapped positions (maps/<id>/tolls.json, see tools/fetch_tolls.py).
 * For looks only: nothing here collides, and there are no bars.
 */
import * as THREE from '../engine';
import { mergeGeometries } from '../engine';
import type { City } from './City';
import { deckAt } from './decks';
import { canvasTexture } from './meshes';
import type { WorldData } from './WorldData';

const NEAR = 16; // booths closer together than this belong to one gate
const ROOF = 5.2; // metres from the road to the underside of the roof

interface Booth {
  x: number;
  y: number;
  z: number;
  fx: number; // the way the road runs
  fz: number;
  half: number; // half the width of its road
  name: string;
  gantry: boolean;
}

/** A sign `w` x `h` metres with `text` on it. */
function signMaterial(text: string, color: string, w: number, h: number) {
  const map = canvasTexture(512, (ctx, s) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, s, s);
    ctx.scale(s / (w * 100), s / (h * 100)); // letters keep their shape on a wide sign
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold ${h * 64}px "Yu Gothic UI", Meiryo, sans-serif`;
    ctx.fillText(text, w * 50, h * 52, w * 92);
  });
  return new THREE.MeshStandardMaterial({ map, roughness: 0.6 });
}

export function buildTolls(data: WorldData, city: City) {
  const group = new THREE.Group();
  const booths: Booth[] = [];
  for (const [x, z, name, gantry] of data.tolls ?? []) {
    // a gate whose road was removed in the editor is left out
    const hit = city.nearestRoad(x, z, (e) => e.motorway, 8) ?? city.nearestRoad(x, z, (e) => e.car, 8);
    if (!hit) continue;
    const l = Math.hypot(hit.dx, hit.dz) || 1;
    booths.push({ x, z, y: city.roadHeight(x, z, deckAt(hit.edge, x, z)), fx: hit.dx / l, fz: hit.dz / l, half: hit.edge.w / 2, name, gantry: !!gantry });
  }
  if (!booths.length) return group;

  const parts = { concrete: [] as THREE.BufferGeometry[], white: [] as THREE.BufferGeometry[], roof: [] as THREE.BufferGeometry[], glass: [] as THREE.BufferGeometry[], yellow: [] as THREE.BufferGeometry[] };
  const signs = new Map<string, { material: THREE.MeshStandardMaterial; geometry: THREE.BufferGeometry[] }>();

  const left = new Set(booths);
  while (left.size) {
    // the booths side by side with the first one left (a Set keeps growing while it is walked)
    const [first] = left;
    left.delete(first);
    const gate = new Set([first]);
    for (const a of gate)
      for (const b of left)
        if (b.gantry === a.gantry && Math.hypot(a.x - b.x, a.z - b.z) < NEAR && Math.abs(a.y - b.y) < 3 && Math.abs(a.fx * b.fx + a.fz * b.fz) > 0.85) {
          left.delete(b);
          gate.add(b);
        }

    // the gate's own frame: `across` the road and `along` it, from the middle of its booths
    const list = [...gate];
    const cx = list.reduce((s, b) => s + b.x, 0) / list.length, cz = list.reduce((s, b) => s + b.z, 0) / list.length;
    let fx = 0, fz = 0;
    for (const b of list) {
      const same = b.fx * first.fx + b.fz * first.fz < 0 ? -1 : 1;
      fx += b.fx * same;
      fz += b.fz * same;
    }
    const l = Math.hypot(fx, fz);
    fx /= l;
    fz /= l;
    const yaw = Math.atan2(fx, fz);
    const lanes = list.map((b) => ({ at: (b.x - cx) * fz - (b.z - cz) * fx, half: b.half })).sort((a, b) => a.at - b.at);
    const low = Math.min(...list.map((b) => b.y)), high = Math.max(...list.map((b) => b.y));
    const from = Math.min(...lanes.map((n) => n.at - n.half)) - 0.6, to = Math.max(...lanes.map((n) => n.at + n.half)) + 0.6;

    const put = (g: THREE.BufferGeometry, across: number, y: number, along: number) => {
      g.rotateY(yaw);
      g.translate(cx + fz * across + fx * along, y, cz - fx * across + fz * along);
      return g;
    };
    const box = (into: THREE.BufferGeometry[], w: number, h: number, d: number, across: number, y: number, along = 0) =>
      into.push(put(new THREE.BoxGeometry(w, h, d).toNonIndexed(), across, y, along));
    /** The sign on both faces of something `depth` deep. */
    const sign = (text: string, color: string, w: number, h: number, across: number, y: number, depth: number) => {
      const key = `${text}|${color}|${w}|${h}`;
      if (!signs.has(key)) signs.set(key, { material: signMaterial(text, color, w, h), geometry: [] });
      for (const side of [1, -1]) {
        const g = new THREE.PlaneGeometry(w, h).toNonIndexed();
        if (side < 0) g.rotateY(Math.PI);
        signs.get(key)!.geometry.push(put(g, across, y, side * (depth / 2 + 0.03)));
      }
    };
    /** A post standing on the road, up to `top` (a little into the ground, for slopes). */
    const post = (across: number, top: number, size: number) => box(parts.white, size, top - low + 0.5, size, across, (top + low - 0.5) / 2);

    const roof = high + ROOF, width = to - from, middle = (from + to) / 2;
    if (first.gantry) {
      // a bare frame over the road, for tolls taken on the move
      post(from, roof + 0.4, 0.45);
      post(to, roof + 0.4, 0.45);
      box(parts.white, width + 0.45, 0.4, 0.5, middle, roof + 0.4);
      sign('ETC', '#5b2a86', 2.4, 0.9, middle, roof + 0.4, 0.5);
      continue;
    }

    const DEPTH = 9;
    box(parts.roof, width + 1.2, 0.8, DEPTH, middle, roof + 0.4);
    box(parts.white, width + 1.25, 0.14, DEPTH + 0.05, middle, roof + 0.62); // a band round the edge
    // the booths of one gate may be named differently: the toll gate's own name goes before the interchange's
    const name = (list.find((b) => b.name.endsWith('料金所')) ?? list.find((b) => b.name))?.name ?? '';
    const title = name.endsWith('料金所') ? name : name ? `${name} 料金所` : '料金所';
    sign(title, '#0d7a4a', Math.min(9, Math.max(4, width)), 1.3, middle, roof + 1.55, 0.3);
    box(parts.white, Math.min(9, Math.max(4, width)) + 0.2, 1.5, 0.3, middle, roof + 1.55);
    for (const lane of lanes) sign('ETC / 一般', '#5b2a86', 2.6, 0.6, lane.at, roof + 0.33, DEPTH);

    // islands with a booth: outside the road at both ends, and between one lane and the next
    const islands = [from, to];
    for (let i = 1; i < lanes.length; i++) if (lanes[i].at - lanes[i - 1].at > 3.5) islands.push((lanes[i].at + lanes[i - 1].at) / 2);
    for (const at of islands) {
      box(parts.concrete, 1, 0.75, 9, at, low); // down into the road, so that it never hangs over a slope
      for (const end of [1, -1]) box(parts.yellow, 1.04, 0.5, 0.5, at, low + 0.45, end * 4.4);
      box(parts.white, 0.9, 1.1, 2, at, high + 0.9); // the booth: a low wall, windows, a lid
      box(parts.glass, 0.86, 0.9, 1.96, at, high + 1.9);
      box(parts.white, 1, 0.2, 2.1, at, high + 2.45);
      for (const along of [2.6, -2.6]) box(parts.white, 0.3, roof - low, 0.3, at, (roof + low) / 2, along);
    }
  }

  const colors = { concrete: 0xb5b3ac, white: 0xe8e9e6, roof: 0x8d9aa8, glass: 0x35495e, yellow: 0xf2c230 };
  const add = (geometry: THREE.BufferGeometry[], material: THREE.MeshStandardMaterial) => {
    if (!geometry.length) return;
    const mesh = new THREE.Mesh(mergeGeometries(geometry), material);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  };
  for (const key of Object.keys(parts) as (keyof typeof parts)[]) add(parts[key], new THREE.MeshStandardMaterial({ color: colors[key], roughness: key === 'glass' ? 0.25 : 0.85 }));
  for (const { material, geometry } of signs.values()) add(geometry, material);
  return group;
}
