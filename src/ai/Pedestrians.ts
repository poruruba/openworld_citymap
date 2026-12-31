import * as THREE from '../engine';
import { MULTI } from '../net/multi';
import type { Game } from '../Game';
import { Character, randomOutfit } from '../entities/Character';
import type { Edge } from '../world/WorldData';
import { angleDiff, rand } from '../config';
import { deckAt } from '../world/decks';

export interface Ped {
  char: Character;
  pos: THREE.Vector3;
  heading: number;
  edge: Edge; // road or path being walked
  i: number; // index of the point being walked towards
  dir: 1 | -1;
  side: 1 | -1; // which side of the road
  lat: number; // -1..1 position across pedestrian streets
  tx: number;
  tz: number;
  pace: number;
  state: 'walk' | 'idle' | 'flee' | 'down';
  t: number;
  vx: number;
  vz: number;
}

const PED_COUNT = 46;
const c = { x: 0, z: 0 };

/** Pedestrians on the real street network: they walk beside roads and along paths, flee from danger, get knocked down. */
export class Pedestrians {
  readonly list: Ped[] = [];
  private tick = 0;

  constructor(private game: Game) {
    for (let k = 0; !MULTI && k < PED_COUNT; k++) {
      const ped: Ped = {
        char: new Character(randomOutfit()),
        pos: new THREE.Vector3(),
        heading: 0, edge: game.city.data.edges[0], i: 1, dir: 1, side: Math.random() < 0.5 ? 1 : -1, lat: rand(-1, 1), tx: 0, tz: 0,
        pace: rand(1.2, 1.9), state: 'walk', t: 0, vx: 0, vz: 0,
      };
      this.list.push(ped);
      game.scene.add(ped.char.group);
      this.respawn(ped, 10, 170);
    }
  }

  /** Sideways distance from the road centre line for this pedestrian (positive = left of a -> b). */
  private offset(p: Ped) {
    const e = p.edge;
    if (e.k >= 5) return p.lat * e.w * 0.35; // pedestrian streets and paths: anywhere across
    if (e.deck) return p.side * Math.max(0.4, e.w / 2 - 0.7); // on an elevated road: within the deck
    return p.side * (e.k <= 2 ? e.w / 2 + 1.3 : Math.max(0.4, e.w / 2 - 0.7)); // beside the carriageway
  }

  /**
   * (x,z), or if that is on a main road's carriageway, the spot beside that road on the side the pedestrian
   * is on: nobody heads for the traffic. They still cross where their way goes over to the other side.
   */
  private kerbside(p: Ped, x: number, z: number) {
    if (p.edge.deck) return { x, z }; // the pavement beside it would be in the air
    for (let k = 0; k < 2; k++) { // twice: the other half of a dual carriageway may be right there
      const h = this.game.city.nearestRoad(x, z, (e) => e.car && !e.motorway && !e.tunnel && (e.k <= 2 || e.lanes > 0), 20);
      if (!h || h.dist >= h.edge.w / 2 + 0.3) break;
      const side = Math.sign((p.pos.x - h.x) * h.dz - (p.pos.z - h.z) * h.dx) || p.side;
      const off = side * (h.edge.w / 2 + 1);
      x = h.x + h.dz * off;
      z = h.z - h.dx * off;
    }
    return { x, z };
  }

  /** Walking along a main road's carriageway (a bend, a cut corner), not across it: drift out to the kerb. */
  private keepOff(p: Ped, dt: number) {
    if (p.edge.deck) return;
    const h = this.game.city.nearestRoad(p.pos.x, p.pos.z, (e) => e.car && !e.motorway && !e.tunnel && (e.k <= 2 || e.lanes > 0), 20);
    if (!h || h.dist >= h.edge.w / 2 || Math.abs(Math.sin(p.heading) * h.dx + Math.cos(p.heading) * h.dz) < 0.87) return;
    const side = Math.sign((p.pos.x - h.x) * h.dz - (p.pos.z - h.z) * h.dx) || p.side;
    p.pos.x += h.dz * side * 2 * dt;
    p.pos.z -= h.dx * side * 2 * dt;
  }

  private setTarget(p: Ped) {
    const q = p.edge.pts, n = q.length / 2;
    const i = Math.max(0, Math.min(n - 1, p.i));
    const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
    const dx = q[i1 * 2] - q[i0 * 2], dz = q[i1 * 2 + 1] - q[i0 * 2 + 1], l = Math.hypot(dx, dz) || 1;
    let off = this.offset(p);
    let x = q[i * 2] + (dz / l) * off, z = q[i * 2 + 1] - (dx / l) * off;
    if (!p.edge.deck && this.game.city.collision.pointBlocked(x, 0, z, 0.3)) {
      // a building hugs the road here: walk at the kerb instead
      off = Math.sign(off) * (p.edge.k <= 2 || p.edge.lanes ? p.edge.w / 2 + 0.4 : Math.max(0.3, p.edge.w / 2 - 0.6));
      x = q[i * 2] + (dz / l) * off;
      z = q[i * 2 + 1] - (dx / l) * off;
    }
    const t = this.kerbside(p, x, z);
    p.tx = t.x + rand(-0.3, 0.3);
    p.tz = t.z + rand(-0.3, 0.3);
  }

  /** Put a pedestrian onto the road nearest to (x,z). */
  private attach(p: Ped, x: number, z: number, snap: boolean) {
    const h = this.game.city.nearestRoad(x, z, (e) => !e.motorway && !e.tunnel, 120);
    if (!h) return false;
    p.edge = h.edge;
    p.dir = Math.random() < 0.5 ? 1 : -1;
    p.i = p.dir > 0 ? h.seg + 1 : h.seg;
    if (snap) {
      const off = this.offset(p);
      p.pos.set(h.x + h.dz * off, 0, h.z - h.dx * off);
      const at = this.kerbside(p, p.pos.x, p.pos.z);
      p.pos.set(at.x, 0, at.z);
    }
    this.setTarget(p);
    return true;
  }

  respawn(p: Ped, minD: number, maxD: number) {
    const pl = this.game.player.pos;
    for (let tries = 0; tries < 12; tries++) {
      p.side = Math.random() < 0.5 ? 1 : -1;
      p.lat = rand(-1, 1);
      if (!this.attach(p, pl.x + rand(-maxD, maxD), pl.z + rand(-maxD, maxD), true)) continue;
      const d = Math.max(Math.abs(p.pos.x - pl.x), Math.abs(p.pos.z - pl.z));
      if (d < minD || d > maxD) continue;
      p.state = 'walk';
      p.vx = p.vz = 0;
      p.char.setDown(false);
      p.heading = Math.atan2(p.tx - p.pos.x, p.tz - p.pos.z);
      return;
    }
  }

  /** Spawn-in-place helper for ejected drivers: they run off along the nearest street. */
  eject(x: number, z: number) {
    let best: Ped | null = null, bd = 0;
    const pl = this.game.player.pos;
    for (const p of this.list) {
      const d = (p.pos.x - pl.x) ** 2 + (p.pos.z - pl.z) ** 2;
      if (d > bd) { bd = d; best = p; }
    }
    if (!best) return;
    const p = best;
    p.pos.set(x, 0, z);
    this.attach(p, x, z, false);
    p.state = 'walk';
    p.char.setDown(false);
    this.scare(p, 10);
  }

  scare(p: Ped, seconds: number) {
    if (p.state === 'down') return;
    p.state = 'flee';
    p.t = seconds;
  }
  /** Everyone within `radius` of a crime runs. */
  scareAround(x: number, z: number, radius: number) {
    for (const p of this.list) if ((p.pos.x - x) ** 2 + (p.pos.z - z) ** 2 < radius * radius) this.scare(p, rand(5, 9));
  }

  knockDown(p: Ped, vx: number, vz: number) {
    p.state = 'down';
    p.t = 14;
    p.vx = vx;
    p.vz = vz;
    p.char.setDown(true);
  }

  private nextTarget(p: Ped) {
    p.i += p.dir;
    const n = p.edge.pts.length / 2;
    if (p.i < 0 || p.i >= n) {
      // reached the end of this street: take another one from the junction (or turn back at a dead end)
      const d = this.game.city.data, node = p.dir > 0 ? p.edge.b : p.edge.a;
      const opts = d.adj[node].filter((id) => id !== p.edge.id && !d.edges[id].motorway && !d.edges[id].tunnel);
      if (opts.length) {
        const e = d.edges[opts[Math.floor(Math.random() * opts.length)]];
        p.edge = e;
        p.dir = e.a === node ? 1 : -1;
        p.i = p.dir > 0 ? 1 : e.pts.length / 2 - 2;
        // stay on the same side of the street (which of +1 / -1 that is depends on the way the edge is drawn)
        const q = e.pts, s = e.a === node ? 0 : q.length - 4, at = e.a === node ? 0 : 2;
        const across = (p.pos.x - q[s + at]) * (q[s + 3] - q[s + 1]) - (p.pos.z - q[s + at + 1]) * (q[s + 2] - q[s]);
        p.side = across > 0 ? 1 : across < 0 ? -1 : p.side;
      } else {
        p.dir = -p.dir as 1 | -1;
        p.i = Math.max(0, Math.min(n - 1, p.i + p.dir * 2));
      }
    }
    this.setTarget(p);
    if (p.state === 'walk' && Math.random() < 0.08) {
      p.state = 'idle';
      p.t = rand(2, 6);
    }
  }

  /** What the pedestrian stands on: the ground, or the deck of the elevated road they are walking. */
  private height(p: Ped) {
    return this.game.city.roadHeight(p.pos.x, p.pos.z, deckAt(p.edge, p.pos.x, p.pos.z));
  }

  update(dt: number) {
    const g = this.game, pl = g.player;
    const car = pl.vehicle;
    const carFast = car ? Math.abs(car.speed) > 9 : false;
    const doRespawn = (this.tick -= dt) <= 0;
    if (doRespawn) this.tick = 0.5;

    for (const p of this.list) {
      const dxp = p.pos.x - pl.pos.x, dzp = p.pos.z - pl.pos.z;
      const far = Math.max(Math.abs(dxp), Math.abs(dzp));
      if (doRespawn && far > 210) this.respawn(p, 70, 190);
      const grp = p.char.group;
      grp.visible = far < 190;
      if (far > 230) continue;

      if (p.state === 'down') {
        p.pos.x += p.vx * dt;
        p.pos.z += p.vz * dt;
        const k = Math.exp(-4 * dt);
        p.vx *= k;
        p.vz *= k;
        if ((p.t -= dt) <= 0) this.respawn(p, 80, 190);
        grp.position.set(p.pos.x, (p.pos.y = this.height(p)), p.pos.z);
        continue;
      }

      // a fast car bearing down on them is scary
      if (carFast && far < 11 && p.state !== 'flee') this.scare(p, 5);

      let speed = 0;
      if (p.state === 'idle') {
        if ((p.t -= dt) <= 0) p.state = 'walk';
      } else {
        if (p.state === 'flee' && (p.t -= dt) <= 0) p.state = 'walk';
        speed = p.state === 'flee' ? 5.4 : p.pace;
        const tx = p.tx - p.pos.x, tz = p.tz - p.pos.z;
        const d = Math.hypot(tx, tz);
        if (d < 0.5) this.nextTarget(p);
        else {
          const want = Math.atan2(tx, tz);
          p.heading += angleDiff(want, p.heading) * (1 - Math.exp(-10 * dt));
          p.pos.x += Math.sin(p.heading) * speed * dt;
          p.pos.z += Math.cos(p.heading) * speed * dt;
          if (far < 190) this.keepOff(p, dt);
        }
      }

      // vehicles: fast ones knock pedestrians down, slow ones shove them aside
      p.pos.y = this.height(p);
      for (const v of g.vehicles) {
        const vdx = p.pos.x - v.pos.x, vdz = p.pos.z - v.pos.z;
        if (vdx * vdx + vdz * vdz > 14 || Math.abs(p.pos.y - v.pos.y) > 2.5) continue;
        for (let i = 0; i < 2; i++) {
          v.circle(i, c);
          let nx = p.pos.x - c.x, nz = p.pos.z - c.z;
          const r = v.radius + 0.3, d2 = nx * nx + nz * nz;
          if (d2 >= r * r || d2 < 1e-6) continue;
          const d = Math.sqrt(d2);
          nx /= d;
          nz /= d;
          p.pos.x += nx * (r - d);
          p.pos.z += nz * (r - d);
          const closing = v.vx * nx + v.vz * nz;
          if (closing > 3.5) {
            this.knockDown(p, v.vx * 0.8 + nx * 3, v.vz * 0.8 + nz * 3);
            g.onPedRunOver(p, v, closing);
          }
          break;
        }
        if ((p.state as string) === 'down') break;
      }
      if ((p.state as string) === 'down') continue;

      // the player on foot is solid too
      if (!car && far < 1) {
        const d = Math.hypot(dxp, dzp);
        if (d < 0.7 && d > 1e-4) {
          p.pos.x += (dxp / d) * (0.7 - d);
          p.pos.z += (dzp / d) * (0.7 - d);
        }
      }

      grp.position.set(p.pos.x, (p.pos.y = this.height(p)), p.pos.z);
      grp.rotation.y = p.heading;
      p.char.lod(g.camera.position.distanceTo(grp.position));
      if (far < 90) p.char.animate(dt, speed);
    }
  }
}
