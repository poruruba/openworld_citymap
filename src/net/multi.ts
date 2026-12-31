/**
 * Playing together on one LAN (served by tools/multi_server.mjs): where the player is goes out ten times a second, and
 * those on the same map are shown with their names. They are shown only; nothing runs into them.
 */
import * as THREE from '../engine';
import type { Game } from '../Game';
import { Vehicle, type VehicleKind } from '../entities/Vehicle';
import { Character } from '../entities/Character';
import { Helicopter } from '../entities/Helicopter';
import { Airplane } from '../entities/Airplane';
import type { Blip, Pin } from '../ui/Hud';
import { CELL_ID } from '../world/cells';
import { angleDiff, damp } from '../config';

/** Whether this page came from the server for playing together. */
export let MULTI = false;
export async function detectMulti() {
  MULTI = await fetch('multi.json', { cache: 'no-store' })
    .then((r) => r.ok && r.json())
    .then((j) => j?.multi === true)
    .catch(() => false);
}

const NAME = 'citymap.name';
const COLOR = 'citymap.color'; // kept for the tab, to have the same one on the next map
export const playerName = () => localStorage.getItem(NAME) ?? '';
export const setPlayerName = (name: string) => localStorage.setItem(NAME, name.slice(0, 12));

const COLORS = [0x2a6fdb, 0xd8342c, 0x2f9e56, 0xe6a11a, 0x8e44c9, 0x16a5a5, 0xe0559a, 0x6b4a2f];
/** One's own colour as last given to this tab, before the server is heard from. */
export const myColor = () => COLORS[Number(sessionStorage.getItem(COLOR) ?? 0) % COLORS.length];
/** Tells the server which tab this is, to be known again on the next map. */
export function myKey() {
  let key = sessionStorage.getItem('citymap.key');
  if (!key) sessionStorage.setItem('citymap.key', (key = Math.random().toString(36).slice(2)));
  return key;
}
const colorOf = (o: { to: State }) => COLORS[(o.to.c ?? 0) % COLORS.length];
const hex = (c: number) => '#' + c.toString(16).padStart(6, '0');
const KINDS = ['prius', 'alphard', 'taxi', 'ambulance', 'firetruck', 'bus'];

type Mode = 'foot' | 'car' | 'heli' | 'plane';
/** A car standing with nobody in it. */
interface Parked {
  k: VehicleKind;
  x: number;
  y: number;
  z: number;
  h: number;
}
const PARKED_MOST = 4; // of one player's cars told and shown
interface State {
  t: 's';
  n: string;
  m: Mode;
  k: VehicleKind;
  x: number;
  y: number;
  z: number;
  h: number;
  p: number; // nose up or down
  s: number; // speed, m/s
  w: number; // front wheels
  c?: number; // which colour is theirs; put in by the server
  q: Parked[]; // their cars standing about
}
interface Other {
  to: State;
  at: THREE.Vector3;
  heading: number;
  seen: number; // ms, of the last word from them
  shape: string; // what is drawn: mode and kind
  object: THREE.Object3D | null;
  step: (dt: number, o: Other) => void;
  label: HTMLDivElement;
  parked: Vehicle[];
}

export class Others {
  private others = new Map<number, Other>();
  private socket: WebSocket | null = null;
  id = 0;
  color = COLORS[0]; // one's own
  onRace: (message: any) => void = () => {};
  private labels = document.createElement('div');

  constructor(private game: Game, root: HTMLElement) {
    this.labels.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none';
    root.prepend(this.labels); // under the rest of the screen
    this.connect();
    window.addEventListener('pagehide', () => this.socket?.close()); // gone at once for the others
    setInterval(() => this.send(), 100);
  }

  private connect() {
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/multi?cell=${CELL_ID}&color=${sessionStorage.getItem(COLOR) ?? ''}&key=${myKey()}`);
    this.socket = socket;
    socket.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'hi') {
        this.id = m.id;
        sessionStorage.setItem(COLOR, String(m.c));
        const color = (this.color = COLORS[m.c % COLORS.length]);
        this.game.player.char.wear(color); // as the others see us
        this.game.takeStartPlace(m.c, color);
        this.onRace(m);
      }
      else if (m.t === 'bye') this.remove(m.id);
      else if (m.t === 's') this.hear(m.id, m);
      else this.onRace(m);
    };
    socket.onclose = () => {
      this.onRace({ t: 'gone' });
      for (const id of [...this.others.keys()]) this.remove(id);
      setTimeout(() => this.connect(), 2000);
    };
  }

  tell(message: object) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private send() {
    const g = this.game, p = g.player, car = p.vehicle, air = g.heli;
    if (this.socket?.readyState !== WebSocket.OPEN || g.state === 'menu') return;
    const pos = air?.pos ?? car?.pos ?? p.pos, r = (v: number) => Math.round(v * 100) / 100;
    const state: State = {
      t: 's',
      n: playerName() || `プレイヤー${this.id}`,
      m: air ? (air.airliner ? 'plane' : 'heli') : car ? 'car' : 'foot',
      k: car?.kind ?? 'prius',
      x: r(pos.x),
      y: r(pos.y),
      z: r(pos.z),
      h: r(air?.heading ?? car?.heading ?? p.heading),
      p: r(air?.group.rotation.x ?? car?.mesh.rotation.x ?? 0),
      s: r(air?.airspeed ?? car?.speed ?? p.speed),
      w: r(car?.steerAngle ?? 0),
      // there is no traffic, so every car here that nobody is in is one of this player's own
      q: g.vehicles
        .filter((v) => v !== car && v.driver === 'none')
        .slice(-PARKED_MOST)
        .map((v) => ({ k: v.kind, x: r(v.pos.x), y: r(v.pos.y), z: r(v.pos.z), h: r(v.heading) })),
    };
    this.socket.send(JSON.stringify(state));
  }

  private hear(id: number, s: State) {
    if (![s.x, s.y, s.z, s.h, s.p, s.s, s.w].every(Number.isFinite) || !KINDS.includes(s.k)) return;
    let o = this.others.get(id);
    if (!o) {
      const label = document.createElement('div');
      label.style.cssText = 'position:absolute;transform:translate(-50%,-100%);padding:2px 8px;border-radius:6px;color:#fff;font:bold 13px sans-serif;white-space:nowrap';
      label.style.background = hex(COLORS[(s.c ?? 0) % COLORS.length]);
      this.labels.append(label);
      o = { to: s, at: new THREE.Vector3(s.x, s.y, s.z), heading: s.h, seen: 0, shape: '', object: null, step: () => {}, label, parked: [] };
      this.others.set(id, o);
      this.game.hud.notify(`${String(s.n).slice(0, 12)} さんが来ました。`);
    }
    o.to = s;
    o.seen = performance.now();
    o.label.textContent = String(s.n).slice(0, 12);
    const shape = s.m === 'car' ? `car ${s.k}` : s.m;
    if (shape !== o.shape) this.dress(o, shape);
    this.park(o, Array.isArray(s.q) ? s.q.slice(0, PARKED_MOST) : []);
  }

  /** Their cars standing about, in their colour. */
  private park(o: Other, list: Parked[]) {
    const good = list.filter((c) => KINDS.includes(c.k) && [c.x, c.y, c.z, c.h].every(Number.isFinite));
    for (let i = 0; i < Math.max(good.length, o.parked.length); i++) {
      const to = good[i];
      let v: Vehicle | undefined = o.parked[i];
      if (v && v.kind !== to?.k) {
        this.game.scene.remove(v.mesh);
        v = undefined;
      }
      if (!to) continue;
      if (!v) {
        v = o.parked[i] = new Vehicle(to.k, colorOf(o));
        this.game.scene.add(v.mesh);
      }
      v.pos.set(to.x, to.y, to.z);
      v.heading = to.h;
      v.animate(0);
      v.sync();
    }
    o.parked.length = good.length;
  }

  /** The thing to show them as: their car, themselves on foot, or what they fly. */
  private dress(o: Other, shape: string) {
    if (o.object) this.game.scene.remove(o.object);
    o.shape = shape;
    const m = o.to.m, color = colorOf(o);
    if (m === 'car') {
      const v = new Vehicle(o.to.k, color);
      v.driver = 'player';
      o.object = v.mesh;
      o.step = (dt) => {
        v.pos.copy(o.at);
        v.heading = o.heading;
        v.pitch = o.to.p;
        v.steerAngle = o.to.w;
        v.vx = Math.sin(o.heading) * o.to.s;
        v.vz = Math.cos(o.heading) * o.to.s;
        v.animate(dt);
        v.sync();
      };
    } else if (m === 'foot') {
      const c = new Character({ model: 'man', top: color }); // the same figure as one's own
      o.object = c.group;
      o.step = (dt) => {
        c.group.position.copy(o.at);
        c.group.rotation.y = o.heading;
        c.animate(dt, Math.abs(o.to.s));
      };
    } else {
      const home = { x: o.to.x, z: o.to.z, heading: o.to.h };
      const a = m === 'plane' ? new Airplane(home, this.game.city, this.game.renderer.capabilities.maxTextureSize) : new Helicopter(home, this.game.city);
      o.object = a.group;
      o.step = (dt) => {
        if (a instanceof Helicopter) a.turnRotors(dt);
        a.pos.copy(o.at);
        a.heading = o.heading;
        a.sync();
        a.group.rotation.x = o.to.p;
      };
    }
    this.game.scene.add(o.object);
  }

  private remove(id: number) {
    const o = this.others.get(id);
    if (!o) return;
    if (o.object) this.game.scene.remove(o.object);
    o.label.remove();
    for (const v of o.parked) this.game.scene.remove(v.mesh);
    this.others.delete(id);
  }

  /** Every frame, paused or not: move the others towards where they last said they were, going. */
  update(dt: number) {
    const now = performance.now(), camera = this.game.camera, v = new THREE.Vector3();
    for (const [id, o] of this.others) {
      if (now - o.seen > 5000) {
        this.remove(id);
        continue;
      }
      const s = o.to, ahead = Math.min(0.3, (now - o.seen) / 1000) * s.s;
      const x = s.x + Math.sin(s.h) * ahead, z = s.z + Math.cos(s.h) * ahead;
      if (Math.hypot(x - o.at.x, z - o.at.z) > 25) o.at.set(x, s.y, z); // moved at a stroke
      o.at.set(damp(o.at.x, x, 12, dt), damp(o.at.y, s.y, 12, dt), damp(o.at.z, z, 12, dt));
      o.heading += angleDiff(s.h, o.heading) * Math.min(1, 12 * dt);
      o.step(dt, o);
      // the name over their head
      v.set(o.at.x, o.at.y + 2.1, o.at.z).applyMatrix4(camera.matrixWorldInverse);
      const shown = v.z < 0 && v.length() < 300;
      if (shown) v.applyMatrix4(camera.projectionMatrix);
      o.label.style.display = shown ? '' : 'none';
      if (shown) {
        o.label.style.left = `${(v.x + 1) * 50}%`;
        o.label.style.top = `${(1 - v.y) * 50}%`;
      }
    }
  }

  blips(out: Blip[]) {
    for (const o of this.others.values()) out.push({ x: o.at.x, z: o.at.z, color: hex(colorOf(o)), shape: 'dot', size: 5, clampEdge: true });
  }

  pins(): Pin[] {
    return [...this.others.values()].map((o) => ({ x: o.at.x, z: o.at.z, color: hex(colorOf(o)), label: o.label.textContent ?? '' }));
  }
}
