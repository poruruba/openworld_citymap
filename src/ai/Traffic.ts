import type { Game } from '../Game';
import { MULTI } from '../net/multi';
import { Vehicle, VehicleKind } from '../entities/Vehicle';
import type { Edge } from '../world/WorldData';
import { BOUND, clamp, angleDiff, rand } from '../config';
import { deckAt } from '../world/decks';

/** Per-vehicle route state: following a lane polyline towards the node at its end. */
interface Route {
  edge: Edge;
  dir: 1 | -1;
  path: Float32Array; // lane points (x,z)
  i: number; // index of the point being driven towards
  cruise: number;
  blockedT: number;
  ignoreT: number;
  panicT: number;
  stuckT: number;
  reverseT: number;
  deadEnd: boolean;
  next: Next | null; // the road to take after this one, chosen ahead so the car can prepare for the turn
}
interface Next {
  edge: Edge;
  dir: 1 | -1;
  deadEnd: boolean;
  exit: boolean; // the road leaves the map here: the car goes with it
}

const AI_COUNT = 36;
const CRUISE = [13, 11, 9.5, 7, 6, 5, 5];

/** Ambient traffic on the real road graph (left-hand traffic). */
export class Traffic {
  private respawnTick = 0;
  time = 0;

  constructor(private game: Game) {
    for (let k = 0; !MULTI && k < AI_COUNT; k++) this.spawnTraffic(true);
  }

  // ------------------------------------------------------------------ routes
  private newRoute(): Route {
    const e = this.game.city.aiEdges[0];
    return { edge: e, dir: 1, path: this.game.city.lane(e, 1), i: 1, cruise: 10, blockedT: 0, ignoreT: 0, panicT: 0, stuckT: 0, reverseT: 0, deadEnd: false, next: null };
  }
  private setEdge(r: Route, e: Edge, dir: 1 | -1, i = 0) {
    r.edge = e;
    r.dir = dir;
    r.path = this.game.city.lane(e, dir);
    r.i = i;
    r.cruise = CRUISE[e.k] * rand(0.9, 1.1);
    r.deadEnd = false;
    r.next = null;
  }
  private endNode(r: Route) {
    return r.dir > 0 ? r.edge.b : r.edge.a;
  }

  /** Pick the edge to take at the end of the current one. */
  private choose(r: Route): Next {
    const d = this.game.city.data, node = this.endNode(r), n = r.path.length;
    const heading = Math.atan2(r.path[n - 2] - r.path[n - 4], r.path[n - 1] - r.path[n - 3]);
    let best: Edge | null = null, bestDir: 1 | -1 = 1, bestScore = Infinity;
    for (const id of d.adj[node]) {
      const e = d.edges[id];
      if (e === r.edge || !e.ai) continue;
      const dir: 1 | -1 | 0 = e.a === node ? 1 : e.oneway ? 0 : -1;
      if (!dir) continue;
      const far = dir > 0 ? e.b : e.a;
      // prefer carrying straight on, with some randomness so traffic spreads out
      const p = this.game.city.lane(e, dir);
      const turn = Math.abs(angleDiff(Math.atan2(p[2] - p[0], p[3] - p[1]), heading));
      const score = turn + Math.random() * 1.6 + (far === node ? 9 : 0);
      if (score < bestScore) { bestScore = score; best = e; bestDir = dir; }
    }
    if (best) return { edge: best, dir: bestDir, deadEnd: false, exit: false };
    // no way on. A road cut by the map edge carries on beyond it; a real dead end in town means turning
    // round if the road allows, otherwise waiting to be recycled
    const exit = Math.abs(r.path[n - 2]) > BOUND.x - 10 || Math.abs(r.path[n - 1]) > BOUND.z - 10;
    return { edge: r.edge, dir: r.edge.oneway ? r.dir : (-r.dir as 1 | -1), deadEnd: true, exit };
  }

  private advance(r: Route) {
    const n = r.next ?? this.choose(r);
    if (n.deadEnd && n.edge.oneway) {
      r.i = r.path.length / 2 - 1;
      r.next = n;
    } else this.setEdge(r, n.edge, n.dir, 1);
    r.deadEnd = n.deadEnd;
  }

  /**
   * Walks the road ahead of the car: returns the point to steer at, `reach` metres on,
   * and the speed to be doing now so as to be slow enough for the bends coming up.
   */
  private lookAhead(r: Route, px: number, pz: number, reach: number) {
    const next = (r.next ??= this.choose(r));
    const after = next.exit || (next.deadEnd && next.edge.oneway) ? null : this.game.city.lane(next.edge, next.dir);
    const n = r.path.length / 2, i = Math.min(Math.max(1, r.i), n - 1);
    // start from the car's place on the stretch of lane it is on
    let ax = r.path[i * 2 - 2], az = r.path[i * 2 - 1];
    const sx = r.path[i * 2] - ax, sz = r.path[i * 2 + 1] - az;
    const t = clamp(((px - ax) * sx + (pz - az) * sz) / (sx * sx + sz * sz || 1), 0, 1);
    ax += sx * t; az += sz * t;
    let heading = Math.atan2(sx, sz), dist = 0, speed = Infinity, tx = ax, tz = az, aimed = false;
    const total = n - i + (after ? after.length / 2 : 0);
    for (let k = 0; k < total && dist < 30; k++) {
      const path = k < n - i ? r.path : after!, j = k < n - i ? i + k : k - (n - i);
      const bx = path[j * 2], bz = path[j * 2 + 1], len = Math.hypot(bx - ax, bz - az);
      if (len < 0.3) continue;
      // a bend where this stretch begins: the sharper it is, the slower the car has to be there
      const h = Math.atan2(bx - ax, bz - az), bend = Math.abs(angleDiff(h, heading));
      heading = h;
      if (bend > 0.25) speed = Math.min(speed, (bend > 1 ? 3.2 : bend > 0.55 ? 4.5 : 7) + Math.max(0, dist - 3) * 0.45);
      if (!aimed) {
        const f = Math.min(1, (reach - dist) / len);
        tx = ax + (bx - ax) * f; tz = az + (bz - az) * f;
        aimed = dist + len >= reach;
      }
      dist += len;
      ax = bx; az = bz;
    }
    return { tx, tz, speed };
  }

  private spotFree(x: number, z: number, radius = 9) {
    for (const v of this.game.vehicles) if ((v.pos.x - x) ** 2 + (v.pos.z - z) ** 2 < radius * radius) return false;
    return true;
  }

  /** Find a lane position between minD and maxD from the player. */
  private pickSpawn(minD: number, maxD: number, r: Route) {
    const p = this.game.player.pos, edges = this.game.city.aiEdges;
    for (let tries = 0; tries < 30; tries++) {
      const e = edges[Math.floor(Math.random() * edges.length)];
      const dir: 1 | -1 = e.oneway || Math.random() < 0.5 ? 1 : -1;
      const path = this.game.city.lane(e, dir), n = path.length / 2;
      const i = 1 + Math.floor(Math.random() * (n - 1)), f = Math.random();
      const x = path[i * 2 - 2] + (path[i * 2] - path[i * 2 - 2]) * f, z = path[i * 2 - 1] + (path[i * 2 + 1] - path[i * 2 - 1]) * f;
      const d = Math.max(Math.abs(x - p.x), Math.abs(z - p.z));
      if (d < minD || d > maxD || !this.spotFree(x, z)) continue;
      // not right at the map edge, where it would leave at once or have no room to move
      if (Math.abs(x) > BOUND.x - 20 || Math.abs(z) > BOUND.z - 20) continue;
      this.setEdge(r, e, dir, i);
      return { x, z, heading: Math.atan2(path[i * 2] - path[i * 2 - 2], path[i * 2 + 1] - path[i * 2 - 1]) };
    }
    return null;
  }

  private spawnTraffic(initial: boolean, reuse?: Vehicle) {
    if (!this.game.city.aiEdges.length) return; // no road for cars on this map
    const r: Route = reuse?.ai ?? this.newRoute();
    // a car being moved must leave where it is now: if no spot near the player turns up, anywhere out of sight will do
    const s = this.pickSpawn(initial ? 25 : 110, initial ? 420 : 300, r) ?? (reuse ? this.pickSpawn(110, 2000, r) : null);
    if (!s) return;
    const kinds: VehicleKind[] = ['prius', 'prius', 'prius', 'prius', 'alphard', 'alphard', 'alphard', 'taxi', 'taxi', 'ambulance', 'firetruck', 'bus'];
    const v = reuse ?? this.game.addVehicle(kinds[Math.floor(Math.random() * kinds.length)], s.x, s.z, s.heading);
    v.place(s.x, s.z, s.heading);
    // on an elevated road the car starts up on the deck: left to itself it would settle on the ground under it
    v.settle(this.game.city, deckAt(r.edge, s.x, s.z));
    v.ai = r;
    v.driver = 'ai';
    r.panicT = r.blockedT = r.ignoreT = 0;
    const sp = r.cruise * 0.7;
    v.vx = Math.sin(s.heading) * sp;
    v.vz = Math.cos(s.heading) * sp;
  }

  // ------------------------------------------------------------------ update
  update(dt: number) {
    const g = this.game, p = g.player;
    this.time += dt;
    let aiCount = 0;
    for (const v of g.vehicles) {
      if (v.driver === 'ai') {
        aiCount++;
        this.drive(v, dt);
      }
    }

    if ((this.respawnTick -= dt) <= 0) {
      this.respawnTick = 0.4;
      // far-away traffic is recycled near the player; abandoned traffic cars are reused first
      let recycled = 0;
      for (let k = g.vehicles.length - 1; k >= 0; k--) {
        const v = g.vehicles[k];
        if (!v.ai || v === p.vehicle) continue;
        const far = Math.max(Math.abs(v.pos.x - p.pos.x), Math.abs(v.pos.z - p.pos.z));
        const gone = (v.ai as Route).deadEnd && far > 90;
        if (v.driver === 'ai' && (far > 330 || gone) && recycled < 3) {
          this.spawnTraffic(false, v);
          recycled++;
        } else if (v.driver === 'none' && far > 280 && aiCount < AI_COUNT && recycled < 3) {
          this.spawnTraffic(false, v);
          aiCount++;
          recycled++;
        }
      }
      if (aiCount < AI_COUNT && g.vehicles.length < 150) this.spawnTraffic(false);
    }
  }

  private drive(v: Vehicle, dt: number) {
    const g = this.game, r = v.ai as Route;
    const px = v.pos.x, pz = v.pos.z;
    const vf = v.speed;
    const fx = Math.sin(v.heading), fz = Math.cos(v.heading);
    let target = r.cruise;
    v.handbrake = false;

    // advance along the lane: move on once the current point is reached or passed
    for (let guard = 0; guard < 4; guard++) {
      const path = r.path, n = path.length / 2;
      if (r.i >= n) {
        this.advance(r);
        if (r.deadEnd && r.edge.oneway) break;
        continue;
      }
      const qx = path[r.i * 2], qz = path[r.i * 2 + 1];
      const j = Math.max(0, r.i - 1);
      const sx = qx - path[j * 2], sz = qz - path[j * 2 + 1];
      const passed = r.i > 0 && (px - qx) * sx + (pz - qz) * sz > 0;
      if (passed || (px - qx) ** 2 + (pz - qz) ** 2 < 16) r.i++;
      else break;
    }
    const last = r.path.length / 2 - 1;
    const { tx, tz, speed } = this.lookAhead(r, px, pz, clamp(2.5 + Math.abs(vf) * 0.45, 3, 8));
    target = Math.min(target, speed);
    // slow for the junction at the end of the edge, and give way to crossing traffic already nearer to it
    const ex = r.path[last * 2], ez = r.path[last * 2 + 1];
    const toEnd = Math.hypot(ex - px, ez - pz);
    // out of the map: gone at once, and back on some road away from the player
    if (r.next?.exit && toEnd < 12) return this.spawnTraffic(false, v);
    if (toEnd < 16) {
      target = Math.min(target, 7);
      if (r.deadEnd && r.edge.oneway && toEnd < 6) target = 0;
      if (r.ignoreT <= 0 && toEnd > 4) {
        for (const o of g.vehicles) {
          if (o === v || o.driver === 'none') continue;
          const od = Math.hypot(o.pos.x - ex, o.pos.z - ez);
          if (od > 15 || od >= toEnd || Math.abs(o.speed) < 1.5) continue;
          if (Math.abs(angleDiff(o.heading, v.heading)) > 0.7) { target = 0; break; }
        }
      }
    }

    // obstacle look-ahead (other vehicles, the player, pedestrians)
    if (r.ignoreT > 0) r.ignoreT -= dt;
    if (r.panicT > 0) {
      r.panicT -= dt;
      target = Math.max(target, 15);
    }
    if (r.ignoreT <= 0) {
      const reach = 5.5 + Math.max(0, vf) * 0.9;
      let blocked = target === 0;
      if (!blocked)
        for (const o of g.vehicles) {
          if (o === v || Math.abs(o.pos.y - v.pos.y) > 2.5) continue;
          const rx = o.pos.x - px, rz = o.pos.z - pz;
          const fd = rx * fx + rz * fz;
          if (fd <= 0 || fd > reach + 2.5) continue;
          if (Math.abs(rx * fz - rz * fx) < 1.9) { blocked = true; break; }
        }
      if (!blocked && !g.player.vehicle && !g.player.inHeli) blocked = this.ahead(g.player.pos.x - px, g.player.pos.z - pz, fx, fz, reach);
      if (!blocked) for (const ped of g.peds.list) {
        if (ped.state !== 'down' && Math.abs(ped.pos.y - v.pos.y) < 2.5 && this.ahead(ped.pos.x - px, ped.pos.z - pz, fx, fz, reach)) { blocked = true; break; }
      }
      if (blocked) {
        target = 0;
        r.blockedT += dt;
        if (r.blockedT > 5) { r.blockedT = 0; r.ignoreT = 2.4; }
      } else r.blockedT = Math.max(0, r.blockedT - dt * 2);
    } else if (r.ignoreT > 0) target = Math.min(target, 3.5);

    // steering: the wheel angle whose circle passes through the point ahead
    const diff = angleDiff(Math.atan2(tx - px, tz - pz), v.heading);
    const wheel = Math.atan((2 * v.spec.len * 0.62 * Math.sin(diff)) / Math.max(2, Math.hypot(tx - px, tz - pz)));
    v.steer = Math.abs(diff) > 1.6 ? Math.sign(diff) : clamp(wheel / v.lock(vf), -1, 1);
    if (Math.abs(diff) > 0.7) target = Math.min(target, 4);

    // un-stick: back off when wedged against something
    if (r.reverseT > 0) {
      r.reverseT -= dt;
      v.throttle = -1;
      v.steer = -v.steer;
      return;
    }
    if (target > 1 && Math.abs(vf) < 0.8) {
      r.stuckT += dt;
      if (r.stuckT > 2.5) { r.stuckT = 0; r.reverseT = 1.2; }
    } else r.stuckT = 0;

    if (target <= 0.01) {
      v.throttle = vf > 0.4 ? -1 : 0;
      v.handbrake = vf <= 0.4;
    } else if (vf < target - 0.6) v.throttle = 0.55;
    else if (vf > target + 1.5) v.throttle = -0.6;
    else v.throttle = 0.12;
  }

  private ahead(rx: number, rz: number, fx: number, fz: number, reach: number) {
    const fd = rx * fx + rz * fz;
    return fd > 0 && fd < reach && Math.abs(rx * fz - rz * fx) < 1.5;
  }

  /** Called when the player rams or scares an AI driver. */
  panic(v: Vehicle) {
    if (v.driver === 'ai' && v.ai) (v.ai as Route).panicT = 9;
  }
}
