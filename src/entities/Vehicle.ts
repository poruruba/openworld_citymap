import * as THREE from '../engine';
import { City } from '../world/City';
import { BOUND, clamp, damp, angleDiff } from '../config';
import { carAssets, rigMesh, CarAssets, DoorRole } from './car/CarKit';
import { carDef } from './car/models';
import { damageRate } from '../core/damageLevel';

export type VehicleKind = 'prius' | 'alphard' | 'taxi' | 'ambulance' | 'firetruck' | 'bus';
export interface VehicleSpec {
  name: string;
  wheel: number; // tyre diameter
  len: number;
  wid: number;
  maxSpeed: number; // m/s
  accel: number;
  grip: number;
  colors: number[];
}
const PRIUS_COLORS = [0xd9dde2, 0xf4f4f2, 0x1b1c1f, 0x2a4f8f, 0x9a1c26, 0x7d868c, 0xe6c94a];
export const SPECS: Record<VehicleKind, VehicleSpec> = {
  prius: { name: 'プリウス', wheel: 0.68, len: 4.6, wid: 1.8, maxSpeed: 40, accel: 10.5, grip: 7.6, colors: PRIUS_COLORS },
  alphard: { name: 'アルファード', wheel: 0.74, len: 5.0, wid: 1.9, maxSpeed: 34, accel: 8.2, grip: 6.6, colors: [0xf6f5f0, 0xf6f5f0, 0x17181b, 0xc4c8cc, 0x3b3f46] },
  taxi: { name: 'プリウス タクシー', wheel: 0.68, len: 4.6, wid: 1.8, maxSpeed: 38, accel: 10, grip: 7.4, colors: [0xf7c21a] },
  ambulance: { name: '救急車', wheel: 0.78, len: 5.6, wid: 1.95, maxSpeed: 38, accel: 9, grip: 6.8, colors: [0xf4f4f1] },
  firetruck: { name: '消防車', wheel: 1.02, len: 7.6, wid: 2.35, maxSpeed: 31, accel: 6.2, grip: 6, colors: [0xd3191c] },
  bus: { name: 'バス', wheel: 0.96, len: 8.4, wid: 2.34, maxSpeed: 27, accel: 5.2, grip: 6, colors: [0xf1ead6] },
};


export type Driver = 'none' | 'player' | 'ai';

// the player's manual gearbox: top speed of each gear in km/h for a 144 km/h Prius; other vehicles scale with their own top speed
const GEAR_TOPS = [15, 30, 50, 80, 120, 144];
export const GEARS = GEAR_TOPS.length;
const PLAYER_REVERSE_TOP = 15 / 3.6; // m/s backwards, for the player
const PLAYER_ACCEL = 0.5; // share of the car's full acceleration that the player gets (lower = gentler)
// too high a gear for the speed: the share of the pull left at a standstill, rising to all of it at the top of the gear below
const LUG_PULL = [1, 0.5, 0.33, 0.24, 0.18, 0.15];
const push = { x: 0, z: 0 };
const probe = { x: 0, z: 0 };

/** Arcade car: bicycle steering + lateral grip, collides as two circles. */
export class Vehicle {
  readonly mesh: THREE.Mesh;
  readonly pos = new THREE.Vector3();
  readonly spec: VehicleSpec;
  vx = 0;
  vz = 0;
  heading = 0;
  steerAngle = 0;
  throttle = 0; // -1..1
  steer = 0; // -1..1 (positive = left)
  handbrake = false;
  gear = 1; // 1..GEARS, only limits the player
  driver: Driver = 'none';
  /** The driver is the one looking: not drawn. */
  seenFromInside = false;
  impact = 0; // strongest hit this frame (m/s), read by effects and audio
  damage = 0; // 0..100 per cent, from the player's driving; at 100 the car has broken down and has only first gear
  private hitAt = 0; // seconds left in which a further knock is part of the last one
  ai: any = null; // owned by Traffic
  roll = 0;
  pitch = 0;
  readonly radius: number;
  /** Skinned road cars: bones, how far each door is open (0..1) and where it is heading. */
  private car: { assets: CarAssets; bones: THREE.Bone[]; open: Float32Array; want: Float32Array; closeT: number; spin: number; steer: number; crewed: boolean };

  constructor(readonly kind: VehicleKind, color?: number) {
    this.spec = SPECS[kind];
    const c = color ?? this.spec.colors[Math.floor(Math.random() * this.spec.colors.length)];
    const assets = carAssets(carDef(kind), kind, c), { mesh, bones } = rigMesh(assets), n = assets.rig.doors.length;
    this.mesh = mesh;
    this.car = { assets, bones, open: new Float32Array(n), want: new Float32Array(n), closeT: 0, spin: 0, steer: 0, crewed: true };
    this.mesh.rotation.order = 'YXZ';
    this.radius = this.spec.wid * 0.5 + 0.12;
    this.animate(0);
  }

  get broken() {
    return this.damage >= 100;
  }

  harm(amount: number) {
    this.damage = Math.min(100, this.damage + amount);
  }

  /**
   * Damage from the player's driving in this frame: knocks against anything, and the way driven off the roads.
   * Returns the per cent it comes to, which whoever is inside suffers too.
   */
  wear(dt: number, offRoad: boolean) {
    this.hitAt -= dt;
    let amount = offRoad ? Math.abs(this.speed) * dt * 0.15 : 0; // 0.15 % a metre
    if (this.impact > 3 && this.hitAt <= 0) {
      amount += (this.impact - 2) * 1.5;
      this.hitAt = 0.5;
    }
    amount *= damageRate();
    this.harm(amount);
    return amount;
  }

  /** Whether any of the four wheels is past the edge of the road. */
  offRoad(city: City) {
    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    const long = this.spec.len * 0.31, side = this.spec.wid / 2 - 0.15;
    for (const a of [long, -long])
      for (const b of [side, -side])
        if (!city.onRoad(this.pos.x + fx * a + fz * b, this.pos.z + fz * a - fx * b, this.pos.y)) return true;
    return false;
  }

  get speed() {
    return this.vx * Math.sin(this.heading) + this.vz * Math.cos(this.heading);
  }
  place(x: number, z: number, heading: number) {
    this.pos.set(x, 0, z);
    this.heading = heading;
    this.vx = this.vz = 0;
    this.steerAngle = 0;
    this.sync();
  }
  /** Nose-up/down angle of the ground under the car. */
  private slope(city: City) {
    const fx = Math.sin(this.heading) * 1.5, fz = Math.cos(this.heading) * 1.5;
    return -Math.atan2(city.roadHeight(this.pos.x + fx, this.pos.z + fz, this.pos.y) - city.roadHeight(this.pos.x - fx, this.pos.z - fz, this.pos.y), 3);
  }
  /** Sit on the terrain immediately (after spawning or teleporting). */
  settle(city: City, from?: number) {
    this.pos.y = city.roadHeight(this.pos.x, this.pos.z, from); // `from`: the height of the deck to stand on
    this.pitch = this.slope(city);
    this.sync();
  }
  /** Centre of collision circle i (0 = front, 1 = rear). */
  circle(i: number, out: { x: number; z: number }) {
    const o = (i === 0 ? 1 : -1) * this.spec.len * 0.27;
    out.x = this.pos.x + Math.sin(this.heading) * o;
    out.z = this.pos.z + Math.cos(this.heading) * o;
    return out;
  }

  /** How far the front wheels can turn (rad) at a forward speed (m/s). */
  lock(vf: number) {
    // less lock at speed; the player keeps more of it only when steering hard, so small corrections stay small
    const drop = this.driver === 'player' ? 0.46 - 0.16 * this.steer * this.steer : 0.46;
    let lock = 0.62 - drop * clamp(Math.abs(vf) / this.spec.maxSpeed, 0, 1);
    // traffic has narrow corners to get round, the long vehicles most of all
    if (this.driver === 'ai') lock *= 1.4;
    return lock;
  }

  update(dt: number, city: City, gripScale: number) {
    this.impact = 0;
    const moving = this.vx * this.vx + this.vz * this.vz > 0.0004;
    if (this.driver === 'none' && !moving) return;

    const s = this.spec;
    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    const sx = fz, sz = -fx; // side axis
    let vf = this.vx * fx + this.vz * fz;
    let vl = this.vx * sx + this.vz * sz;

    let thr = this.driver === 'none' ? 0 : this.throttle;
    if (this.broken) this.gear = 1;
    const offroad = false;
    const maxSpeed = s.maxSpeed * (offroad ? 0.55 : 1);
    if (thr > 0) {
      if (vf < -0.5) vf += 22 * dt * thr; // braking out of reverse
      else {
        const player = this.driver === 'player';
        const cap = player ? (maxSpeed * GEAR_TOPS[this.gear - 1]) / GEAR_TOPS[GEARS - 1] : maxSpeed;
        // the player's engine still pulls at the top speed, else drag would stop the car short of it
        const accel = s.accel * (player ? PLAYER_ACCEL : 1), pull = maxSpeed * (player ? 1.5 : 1);
        let lug = 1;
        if (player && this.gear > 1) {
          const enough = (maxSpeed * GEAR_TOPS[this.gear - 2]) / GEAR_TOPS[GEARS - 1], low = LUG_PULL[this.gear - 1];
          lug = low + (1 - low) * clamp(vf / enough, 0, 1);
        }
        if (vf <= cap) vf = Math.min(cap, vf + Math.max(0.8, accel * lug) * thr * Math.max(0, 1 - vf / pull) * dt);
      }
    } else if (thr < 0) {
      if (vf > 0.5) vf += 24 * dt * thr; // brakes
      else {
        const cap = this.driver === 'player' ? PLAYER_REVERSE_TOP : Infinity;
        if (vf >= -cap) vf = Math.max(-cap, vf + s.accel * 0.6 * thr * Math.max(0, 1 + vf / (maxSpeed * 0.3)) * dt);
      }
    }
    // rolling resistance + drag
    const drag = (this.driver === 'none' ? 2.2 : 0.5) + Math.abs(vf) * 0.012 + (offroad ? 1.2 : 0);
    vf -= Math.sign(vf) * Math.min(Math.abs(vf), drag * dt);
    // after a downshift the engine holds the car back until it is within the gear's speed
    const limit = (maxSpeed * GEAR_TOPS[this.gear - 1]) / GEAR_TOPS[GEARS - 1];
    if (this.driver === 'player' && vf > limit) vf = Math.max(limit, vf - 8 * dt);
    if (this.handbrake) vf -= Math.sign(vf) * Math.min(Math.abs(vf), 13 * dt);
    const grip = (this.handbrake ? 1.6 : s.grip) * gripScale;
    const slide = Math.abs(vl);
    vl *= Math.exp(-grip * dt);

    this.steerAngle = damp(this.steerAngle, this.steer * this.lock(vf), 9, dt);
    this.heading += ((vf * Math.tan(this.steerAngle)) / (s.len * 0.62)) * dt;

    this.vx = fx * vf + sx * vl;
    this.vz = fz * vf + sz * vl;
    this.pos.x += this.vx * dt;
    this.pos.z += this.vz * dt;

    // static collisions for both circles
    for (let i = 0; i < 2; i++) {
      this.circle(i, probe);
      const bx = probe.x, bz = probe.z;
      if (city.collision.resolveCircle(probe, this.radius, this.pos.y + 0.4, push)) {
        this.pos.x += probe.x - bx;
        this.pos.z += probe.z - bz;
        const vn = this.vx * push.x + this.vz * push.z;
        if (vn < 0) {
          this.vx -= push.x * vn * 1.25;
          this.vz -= push.z * vn * 1.25;
          this.impact = Math.max(this.impact, -vn);
          // glancing hits turn the nose along the wall
          const side = (i === 0 ? 1 : -1) * (push.x * sx + push.z * sz);
          this.heading += clamp(side * -vn * 0.02, -0.08, 0.08);
        }
      }
    }
    if (Math.abs(this.pos.x) > BOUND.x || Math.abs(this.pos.z) > BOUND.z) {
      this.pos.x = clamp(this.pos.x, -BOUND.x, BOUND.x);
      this.pos.z = clamp(this.pos.z, -BOUND.z, BOUND.z);
      this.vx *= 0.5;
      this.vz *= 0.5;
    }
    this.pos.y = damp(this.pos.y, city.roadHeight(this.pos.x, this.pos.z, this.pos.y), 14, dt);
    this.pitch = damp(this.pitch, this.slope(city), 8, dt);
    this.roll = damp(this.roll, clamp(-this.steerAngle * vf * 0.012 + (slide > 2 ? Math.sign(vl) * 0.03 : 0), -0.09, 0.09), 6, dt);
    this.sync();
  }

  sync() {
    this.mesh.position.copy(this.pos);
    this.mesh.rotation.set(this.pitch, this.heading, this.roll);
  }

  /** Open or close the doors with a role ('all' = every door and the tailgate). With `holdFor` they shut again by themselves. */
  setDoors(role: DoorRole | 'all', open: boolean, holdFor = 0) {
    const c = this.car;
    if (!c) return;
    c.assets.rig.doors.forEach((d, i) => {
      if (role === 'all' || d.role === role) c.want[i] = open ? 1 : 0;
    });
    c.closeT = open ? holdFor : 0;
  }
  /** Side (+1 left, -1 right) and distance along the car at which the driver gets in and out. */
  /** Where the driver's eyes are. */
  eye(out: THREE.Vector3) {
    const [x, y, seatZ] = this.car.assets.rig.seat, // cars: leaning a little towards the windscreen; the bus sits back, or its wheel would be under the chin
      z = seatZ + (this.kind === 'bus' ? -0.1 : 0.22),
      s = Math.sin(this.heading), c = Math.cos(this.heading);
    return out.set(this.pos.x + x * c + z * s, this.pos.y + y + 0.75 - z * Math.sin(this.pitch), this.pos.z - x * s + z * c);
  }

  get driverDoor() {
    const seat = this.car?.assets.rig.seat;
    return seat ? { side: Math.sign(seat[0]) || 1, z: seat[2] - 0.15 } : { side: 1, z: 0 };
  }

  /** Wheels, steering, doors and the figure at the wheel. Runs every frame, also for parked cars. */
  animate(dt: number) {
    const c = this.car;
    if (!c) return;
    const rig = c.assets.rig, sp = this.speed;
    if (sp !== 0 || c.steer !== this.steerAngle || dt === 0) {
      c.spin = (c.spin + sp * dt) % 1000;
      c.steer = this.steerAngle;
      for (const w of rig.wheels) {
        c.bones[w.spin].rotation.x = c.spin / w.r;
        if (w.steer >= 0) c.bones[w.steer].rotation.y = c.steer;
      }
    }
    // doors never stay open on a moving car
    if ((c.closeT > 0 && (c.closeT -= dt) <= 0) || Math.abs(sp) > 3) c.want.fill(0);
    rig.doors.forEach((d, i) => {
      if (c.open[i] === c.want[i] && dt > 0) return;
      const t = (c.open[i] += clamp(c.want[i] - c.open[i], -dt * 2.4, dt * 2.4));
      const e = t * t * (3 - 2 * t), bone = c.bones[d.bone], rest = rig.bones[d.bone].pos;
      if (d.kind === 'swing') bone.rotation.y = -d.side * d.amount * e;
      else if (d.kind === 'lift') bone.rotation.x = d.amount * e;
      else {
        // sliding door: pops out of its frame first, then runs back along the flank
        const out = Math.min(1, t * 3.5), back = clamp((t - 0.18) / 0.82, 0, 1);
        bone.position.set(rest[0] + d.side * 0.13 * out * out * (3 - 2 * out), rest[1], rest[2] - d.amount * back * back * (3 - 2 * back));
      }
    });
    const crewed = this.driver !== 'none' && !this.seenFromInside;
    if (crewed !== c.crewed || dt === 0) {
      c.crewed = crewed;
      if (rig.driver >= 0) c.bones[rig.driver].scale.setScalar(crewed ? 1 : 1e-4);
    }
  }

}

const ca = { x: 0, z: 0 }, cb = { x: 0, z: 0 };
/** Pairwise vehicle collisions (two circles each). Returns nothing; sets `impact` on both. */
export function collideVehicles(list: Vehicle[], onHit?: (a: Vehicle, b: Vehicle, impact: number) => void) {
  for (let a = 0; a < list.length; a++) {
    const A = list[a];
    for (let b = a + 1; b < list.length; b++) {
      const B = list[b];
      const dx = A.pos.x - B.pos.x, dz = A.pos.z - B.pos.z;
      if (dx * dx + dz * dz > 49 || Math.abs(A.pos.y - B.pos.y) > 2.5) continue; // one on a deck, one below
      if (A.driver === 'none' && B.driver === 'none' && A.vx === 0 && A.vz === 0 && B.vx === 0 && B.vz === 0) continue;
      for (let i = 0; i < 2; i++)
        for (let j = 0; j < 2; j++) {
          A.circle(i, ca);
          B.circle(j, cb);
          let nx = ca.x - cb.x, nz = ca.z - cb.z;
          const rr = A.radius + B.radius;
          const d2 = nx * nx + nz * nz;
          if (d2 >= rr * rr || d2 < 1e-6) continue;
          const d = Math.sqrt(d2);
          nx /= d;
          nz /= d;
          const pen = (rr - d) / 2;
          A.pos.x += nx * pen; A.pos.z += nz * pen;
          B.pos.x -= nx * pen; B.pos.z -= nz * pen;
          const vn = (A.vx - B.vx) * nx + (A.vz - B.vz) * nz;
          if (vn < 0) {
            const jimp = -1.3 * vn * 0.5;
            A.vx += nx * jimp; A.vz += nz * jimp;
            B.vx -= nx * jimp; B.vz -= nz * jimp;
            A.impact = Math.max(A.impact, -vn);
            B.impact = Math.max(B.impact, -vn);
            if (onHit && -vn > 2) onHit(A, B, -vn);
            // off-centre hits spin the cars a little
            const spin = clamp(-vn * 0.012, 0, 0.08);
            A.heading += (i === 0 ? 1 : -1) * (nx * Math.cos(A.heading) - nz * Math.sin(A.heading)) * spin;
            B.heading -= (j === 0 ? 1 : -1) * (nx * Math.cos(B.heading) - nz * Math.sin(B.heading)) * spin;
          }
        }
    }
  }
}
