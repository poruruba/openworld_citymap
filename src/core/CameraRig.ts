import * as THREE from '../engine';
import { Input } from './Input';
import { CollisionWorld } from '../world/Collision';
import { clamp, damp, angleDiff } from '../config';

/** How far below level the first-person view rests, in radians. */
const FIRST_PITCH = 0.3;

/** Third-person orbit camera with wall avoidance and auto-follow behind vehicles. */
export class CameraRig {
  yaw = Math.PI;
  pitch = 0.28;
  private dist = 5;
  private idle = 0;
  private focus = new THREE.Vector3();
  private initialised = false;
  /** See through the eyes of whoever is walking, driving or flying; kept for next time. */
  first = localStorage.getItem('view.first') === 'on';
  private heading: number | null = null;
  constructor(readonly camera: THREE.PerspectiveCamera) {
    if (this.first) this.pitch = FIRST_PITCH;
  }
  shake = 0;
  /** Extra distance and focus height for large vehicles (the airliner). */
  extraDist = 0;
  lift = 0;
  /** Terrain height lookup so the camera never dips below the ground. */
  groundAt: (x: number, z: number) => number = () => 0;
  /** Holds the camera inside a tunnel when what it looks at is in one. */
  confine: (focus: THREE.Vector3, x: number, y: number, z: number) => { x: number; y: number; z: number } | null = () => null;

  /** Direction the camera looks along on the ground plane (unit x,z). */
  forward(out: { x: number; z: number }) {
    out.x = -Math.sin(this.yaw);
    out.z = -Math.cos(this.yaw);
    return out;
  }

  toggle() {
    this.first = !this.first;
    localStorage.setItem('view.first', this.first ? 'on' : 'off');
    this.pitch = this.first ? FIRST_PITCH : 0.28;
    this.initialised = false;
    this.camera.near = 0.3;
    this.camera.updateProjectionMatrix();
  }

  /** The view from `eye`. The mouse looks around; in a vehicle it turns with it and drifts back to straight ahead. */
  updateFirst(dt: number, input: Input, eye: THREE.Vector3, vehicleHeading: number | null, speed: number) {
    if (input.mouseDX !== 0 || input.mouseDY !== 0) this.idle = 0;
    else this.idle += dt;
    this.yaw -= input.mouseDX * 0.0024;
    this.pitch = clamp(this.pitch + input.mouseDY * 0.0024, -0.7, 0.9);
    if (vehicleHeading !== null) {
      if (this.heading !== null) this.yaw += angleDiff(vehicleHeading, this.heading);
      if (this.idle > 1.2 && Math.abs(speed) > 1.5) {
        this.yaw += angleDiff(vehicleHeading + Math.PI, this.yaw) * (1 - Math.exp(-4 * dt));
        this.pitch = damp(this.pitch, FIRST_PITCH, 2, dt);
      }
    }
    this.heading = vehicleHeading;
    const cam = this.camera, cp = Math.cos(this.pitch);
    cam.position.copy(eye);
    if (this.shake > 0.001) {
      cam.position.x += (Math.random() - 0.5) * this.shake * 0.4;
      cam.position.y += (Math.random() - 0.5) * this.shake * 0.4;
      this.shake *= Math.exp(-6 * dt);
    }
    this.focus.set(eye.x - Math.sin(this.yaw) * cp * 10, eye.y - Math.sin(this.pitch) * 10, eye.z - Math.cos(this.yaw) * cp * 10);
    cam.lookAt(this.focus);
    this.initialised = false; // the orbit camera starts afresh when it takes over again
    const fov = vehicleHeading !== null ? 84 : 70; // wider from a cockpit, to see past the dashboard and pillars
    if (cam.near !== 0.1 || Math.abs(cam.fov - fov) > 0.05) {
      cam.near = 0.1; // the windscreen pillars and dashboard are close
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }

  update(dt: number, input: Input, target: THREE.Vector3, vehicleHeading: number | null, speed: number, world: CollisionWorld) {
    const sens = 0.0024;
    if (input.mouseDX !== 0 || input.mouseDY !== 0) this.idle = 0;
    else this.idle += dt;
    this.yaw -= input.mouseDX * sens;
    this.pitch = clamp(this.pitch + input.mouseDY * sens, -0.25, 1.25);

    const driving = vehicleHeading !== null;
    if (driving && this.idle > 1.2 && Math.abs(speed) > 1.5) {
      // settle behind the car, also when reversing: the view does not swing round
      const want = vehicleHeading! + Math.PI;
      this.yaw += angleDiff(want, this.yaw) * (1 - Math.exp(-2.6 * dt));
      this.pitch = damp(this.pitch, 0.24, 1.5, dt);
    }
    const wantDist = (driving ? 8.5 + Math.min(1.5, Math.abs(speed) * 0.035) : 4.6) + this.extraDist;
    this.dist = damp(this.dist, wantDist, 4, dt);

    const head = (driving ? 1.5 : 1.55) + this.lift;
    if (!this.initialised) {
      this.focus.set(target.x, target.y + head, target.z);
      this.initialised = true;
    }
    this.focus.x = damp(this.focus.x, target.x, driving ? 40 : 18, dt);
    this.focus.z = damp(this.focus.z, target.z, driving ? 40 : 18, dt);
    this.focus.y = damp(this.focus.y, target.y + head, 10, dt);

    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const dx = Math.sin(this.yaw) * cp, dy = sp, dz = Math.cos(this.yaw) * cp;
    // march outwards; stop before the first blocked sample so walls never hide the player
    let d = this.dist;
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      const t = (this.dist * i) / steps;
      if (world.pointBlocked(this.focus.x + dx * t, this.focus.y + dy * t, this.focus.z + dz * t, 0.35)) {
        d = Math.max(0.6, (this.dist * (i - 1)) / steps);
        break;
      }
    }
    const cam = this.camera;
    const camX = this.focus.x + dx * d, camZ = this.focus.z + dz * d;
    const held = this.confine(this.focus, camX, this.focus.y + dy * d, camZ);
    if (held) cam.position.set(held.x, held.y, held.z);
    else cam.position.set(camX, Math.max(this.groundAt(camX, camZ) + 0.4, this.focus.y + dy * d), camZ);
    if (this.shake > 0.001) {
      cam.position.x += (Math.random() - 0.5) * this.shake;
      cam.position.y += (Math.random() - 0.5) * this.shake;
      this.shake *= Math.exp(-6 * dt);
    }
    cam.lookAt(this.focus);
    const fov = 62 + Math.min(6, Math.abs(speed) * 0.15) * (driving ? 1 : 0.4);
    if (Math.abs(cam.fov - fov) > 0.05) {
      cam.fov = damp(cam.fov, fov, 3, dt);
      cam.updateProjectionMatrix();
    }
  }

  snap(target: THREE.Vector3, yaw: number) {
    this.yaw = yaw;
    this.initialised = false;
    this.heading = null;
    this.focus.copy(target);
  }
}
