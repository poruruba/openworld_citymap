/**
 * Filling stations at their mapped places (maps/<id>/fuel.json, see tools/fetch_fuel.py): a canopy the size of the
 * building mapped there, which it takes the place of, with pumps under it and a sign by the road. Names and colours
 * only, no logos. Cars stop at the pillars and the pump islands.
 */
import * as THREE from '../engine';
import { mergeGeometries } from '../engine';
import type { City } from './City';
import { canvasTexture } from './meshes';
import type { WorldData } from './WorldData';

const ROOF = 4.8; // metres from the ground to the underside of the canopy
const THICK = 0.9;
const BIG = 900; // m²: a building larger than this only has a station somewhere in it, and stays

/** A canopy: its middle, the unit vector along its length, and its sides. */
export interface Station { x: number; z: number; ux: number; uz: number; w: number; d: number; name: string; color: string }

const BRANDS: [RegExp, string][] = [
  [/eneos|エネオス/i, '#e8641b'],
  [/apollo|idemitsu|出光|アポロ|シェル|shell/i, '#c8161d'],
  [/cosmo|コスモ/i, '#1457a8'],
  [/\bja\b|ja-ss|ＪＡ|農協/i, '#1d8a4c'],
];

function inside(p: ArrayLike<number>, x: number, z: number) {
  let found = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2)
    if (p[i + 1] > z !== p[j + 1] > z && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) found = !found;
  return found;
}

function measure(p: ArrayLike<number>) {
  let area = 0, x = 0, z = 0, longest = 0, ux = 1, uz = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    area += p[j] * p[i + 1] - p[i] * p[j + 1];
    x += p[i] / (p.length / 2);
    z += p[i + 1] / (p.length / 2);
    const l = Math.hypot(p[i] - p[j], p[i + 1] - p[j + 1]);
    if (l > longest) (longest = l), (ux = (p[i] - p[j]) / l), (uz = (p[i + 1] - p[j + 1]) / l);
  }
  // its reach along the longest wall and across it
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (let i = 0; i < p.length; i += 2) {
    const a = p[i] * ux + p[i + 1] * uz, b = p[i + 1] * ux - p[i] * uz;
    (a0 = Math.min(a0, a)), (a1 = Math.max(a1, a)), (b0 = Math.min(b0, b)), (b1 = Math.max(b1, b));
  }
  const a = (a0 + a1) / 2, b = (b0 + b1) / 2;
  return { area: Math.abs(area) / 2, x, z, ux, uz, cx: a * ux - b * uz, cz: a * uz + b * ux, w: a1 - a0, d: b1 - b0 };
}

/** Lay out each station and take away the building its canopy replaces. Before anything is built of the buildings. */
export function claimFuel(data: WorldData): Station[] {
  const taken = new Set<WorldData['buildings'][number]>();
  const stations: Station[] = [];
  const size = (v: number, least: number, most: number) => Math.min(most, Math.max(least, v));
  // those put in with the editor (among the shops) come first, and take the place of a mapped one at the same spot
  const placed = data.stores.filter((s) => s.kind === 'gs');
  const all = [
    ...placed.map((s) => ({ x: s.x, z: s.z, name: s.name, brand: '', lot: [] as number[], own: true })),
    ...(data.fuel ?? []).filter(([x, z]) => !placed.some((s) => Math.hypot(s.x - x, s.z - z) < 25)).map(([x, z, name, brand, lot]) => ({ x, z, name, brand, lot, own: false })),
  ];
  for (const { x, z, name, brand, lot, own } of all) {
    const there = data.buildings.filter((bd) => {
      if (taken.has(bd)) return false;
      const m = measure(bd.pts);
      // one put in by hand takes just what was clicked on, or stands right there
      return inside(bd.pts, x, z) || (lot.length >= 6 ? inside(lot, m.x, m.z) : Math.hypot(m.x - x, m.z - z) < (own ? 8 : 15));
    });
    // the canopy is the largest of what stands there; an office beside it stays as mapped
    const roof = there.map((bd) => ({ bd, ...measure(bd.pts) })).filter((m) => m.area < BIG || (own && inside(m.bd.pts, x, z))).sort((a, b) => b.area - a.area)[0];
    const title = name || brand || 'ガソリンスタンド';
    const color = BRANDS.find(([re]) => re.test(`${brand} ${name}`))?.[1] ?? '#3a6ea8';
    if (roof && roof.area > 40) {
      taken.add(roof.bd);
      stations.push({ x: roof.cx, z: roof.cz, ux: roof.ux, uz: roof.uz, w: size(roof.w, 8, 30), d: size(roof.d, 6, 20), name: title, color });
    } else if (!data.buildings.some((bd) => inside(bd.pts, x, z))) {
      // nothing mapped to go by: a common size, within the lot if there is one
      const m = lot.length >= 6 ? measure(lot) : null;
      stations.push({ x: m?.cx ?? x, z: m?.cz ?? z, ux: m?.ux ?? NaN, uz: m?.uz ?? NaN, w: size((m?.w ?? 28) * 0.5, 9, 18), d: size((m?.d ?? 20) * 0.5, 7, 12), name: title, color });
    }
  }
  if (taken.size) data.buildings = data.buildings.filter((bd) => !taken.has(bd));
  return stations;
}

function panel(text: string, color: string, w: number, h: number) {
  const map = canvasTexture(512, (ctx, s) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, s, s);
    ctx.scale(s / (w * 100), s / (h * 100)); // letters keep their shape on a wide sign
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold ${h * 55}px "Yu Gothic UI", Meiryo, sans-serif`;
    ctx.fillText(text, w * 50, h * 52, w * 92);
  });
  return new THREE.MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.25, roughness: 0.6 });
}

export function buildFuel(stations: Station[], city: City) {
  const group = new THREE.Group();
  const parts = new Map<string, THREE.BufferGeometry[]>();

  for (const s of stations) {
    const road = city.nearestRoad(s.x, s.z, (e) => e.car && !e.motorway && !e.tunnel, 60);
    const l = road ? Math.hypot(road.dx, road.dz) || 1 : 1;
    const ux = Number.isNaN(s.ux) ? (road ? road.dx / l : 1) : s.ux, uz = Number.isNaN(s.uz) ? (road ? road.dz / l : 0) : s.uz;
    const vx = -uz, vz = ux; // across
    const yaw = Math.atan2(-uz, ux); // turns +x onto (ux, uz)
    const y = city.groundHeight(s.x, s.z);
    const at = (along: number, across: number) => [s.x + ux * along + vx * across, s.z + uz * along + vz * across] as const;

    const box = (color: string, w: number, h: number, d: number, along: number, up: number, across: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.rotateY(yaw);
      const [x, z] = at(along, across);
      g.translate(x, y + up, z);
      if (!parts.has(color)) parts.set(color, []);
      parts.get(color)!.push(g);
    };
    const solid = (w: number, d: number, along: number, across: number, top: number, base?: number) =>
      city.collision.addPoly(
        [[-w, -d], [w, -d], [w, d], [-w, d]].flatMap(([a, b]) => [...at(along + a / 2, across + b / 2)]),
        y + top, base === undefined ? undefined : y + base,
      );

    box('#b9b7b0', s.w + 2, 0.6, s.d + 2, 0, -0.25, 0); // the forecourt, deep enough not to hang over a slope
    box('#e9e9e6', s.w, THICK, s.d, 0, ROOF + THICK / 2, 0);
    box(s.color, s.w + 0.1, 0.35, s.d + 0.1, 0, ROOF + 0.2, 0); // a band round the edge
    solid(s.w, s.d, 0, 0, ROOF + THICK, ROOF);

    const islands = Math.max(1, Math.min(4, Math.floor(s.w / 6)));
    for (let i = 0; i < islands; i++) {
      const along = ((i + 0.5) / islands - 0.5) * s.w;
      box('#8f8d86', 1.1, 0.25, 3.6, along, 0.15, 0);
      for (const across of [-1, 1]) {
        box('#f2f2ef', 0.75, 1.5, 0.55, along, 1.02, across);
        box(s.color, 0.79, 0.35, 0.59, along, 1.6, across);
        box('#232a33', 0.5, 0.35, 0.6, along, 1.15, across);
      }
      // a pillar at the far end of each island holds the roof
      box('#d8d9d6', 0.4, ROOF, 0.4, along, ROOF / 2, 0);
      solid(1.1, 3.6, along, 0, 1.8);
    }

    // which long side faces the road
    const side = road && (road.x - s.x) * vx + (road.z - s.z) * vz < 0 ? -1 : 1;
    const wide = Math.min(8, s.w * 0.8);
    const front = new THREE.Mesh(new THREE.PlaneGeometry(wide, 0.8).toNonIndexed(), panel(s.name, s.color, wide, 0.8));
    front.geometry.rotateY(yaw + (side > 0 ? 0 : Math.PI));
    const [fx, fz] = at(0, side * (s.d / 2 + 0.08));
    front.geometry.translate(fx, y + ROOF + THICK / 2, fz);
    group.add(front);

    // the tall sign, at the roadside end of the lot if that is clear of the road
    for (const along of [s.w / 2 + 2, -s.w / 2 - 2]) {
      const [x, z] = at(along, side * (s.d / 2 + 1));
      const hit = city.nearestRoad(x, z, (e) => e.car, 12);
      if (hit && hit.dist < hit.edge.w / 2 + 1) continue;
      box('#9a9ea3', 0.35, 6, 0.35, along, 3, side * (s.d / 2 + 1));
      box(s.color, 0.25, 2.2, 2.6, along, 6.6, side * (s.d / 2 + 1));
      // its faces look along the road either way
      for (const face of [1, -1]) {
        const g = new THREE.PlaneGeometry(2.5, 2.1).toNonIndexed();
        g.rotateY(yaw + (face > 0 ? Math.PI / 2 : -Math.PI / 2));
        g.translate(x + ux * face * 0.14, y + 6.6, z + uz * face * 0.14);
        group.add(new THREE.Mesh(g, panel(s.name, s.color, 2.5, 2.1)));
      }
      solid(0.5, 0.5, along, side * (s.d / 2 + 1), 7.7);
      break;
    }
  }

  for (const [color, geometry] of parts) {
    const mesh = new THREE.Mesh(mergeGeometries(geometry), new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.8 }));
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}
