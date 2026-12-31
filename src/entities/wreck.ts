/**
 * Damage to what flies (the helicopter and the airliner): it is heavy, and at 100 % the aircraft cannot be flown any
 * more and comes down on to open ground.
 */
import type * as THREE from '../engine';
import type { City } from '../world/City';
import { BOUND, clamp } from '../config';
import { damageRate } from '../core/damageLevel';

export class Wreck {
  damage = 0; // 0..100 per cent
  private hitAt = 0; // a further blow this soon (s) is part of the last one
  private spot: { x: number; z: number } | null = null; // where it comes down

  get broken() {
    return this.damage >= 100;
  }

  /** The damage of this step's hit (m/s into the wall or ground): 6 % for every m/s past 1. */
  wear(dt: number, impact: number) {
    this.hitAt -= dt;
    if (this.broken || impact <= 2 || this.hitAt > 0) return 0;
    this.hitAt = 0.5;
    const amount = (impact - 1) * 6 * damageRate();
    this.damage = Math.min(100, this.damage + amount);
    return amount;
  }

  /**
   * One step of a broken aircraft on its way down to the nearest open ground that `room` metres round are clear of
   * buildings. Moves `pos`; true once it is there.
   */
  fall(pos: THREE.Vector3, room: number, city: City, dt: number) {
    this.spot ??= city.clearSpot(clamp(pos.x, 20 - BOUND.x, BOUND.x - 20), clamp(pos.z, 20 - BOUND.z, BOUND.z - 20), room);
    const dx = this.spot.x - pos.x, dz = this.spot.z - pos.z, away = Math.hypot(dx, dz);
    const step = Math.min(away, Math.min(30, away * 1.5 + 2) * dt);
    if (away) {
      pos.x += (dx / away) * step;
      pos.z += (dz / away) * step;
    }
    const ground = city.groundHeight(pos.x, pos.z);
    // not down through a roof that is still to be passed
    const roof = city.collision.topBelow(pos.x, pos.z, pos.y + 0.6);
    const floor = away > 1 && roof > ground + 0.6 ? Math.min(pos.y, roof + 3) : ground;
    pos.y = Math.max(floor, pos.y - 9 * dt);
    return away <= 1 && pos.y <= ground;
  }
}
