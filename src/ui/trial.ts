/**
 * Time trials: from a start to a goal in a car, ranked by the time plus a second for every per cent of damage.
 * The course is chosen on the title screen (see world/courses.ts); a run goes on into the next map (see ui/mapEdge.ts).
 */
import * as THREE from '../engine';
import type { Game } from '../Game';
import type { Blip, Pin } from './Hud';
import { CELL_ID } from '../world/cells';
import { RUN, clock, courseName, goToStart, here, length, loadCourses, pointName, saveCourses, score, setActive, type Course, type Result, type Run, type Saved } from '../world/courses';

const REACH = 9; // metres from the goal that count as there
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
.trial { position: absolute; inset: 0; z-index: 6; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,0.5); pointer-events: auto; }
.trial > div { width: min(560px, 94vw); max-height: 92vh; overflow: auto; padding: 18px 22px; border-radius: 14px; background: rgba(14,16,28,0.95); border: 1px solid rgba(255,255,255,0.15); font-size: 14px; }
.trial h2 { margin: 0 0 8px; font-size: 20px; }
.trial button { font: inherit; color: #fff; background: rgba(255,255,255,0.14); border: 0; border-radius: 8px; padding: 8px 16px; margin: 12px 8px 0 0; cursor: pointer; }
.trial button.go { background: linear-gradient(90deg, #ff4fa0, #ff7a59); font-weight: 700; }
.trial .result { padding: 10px 14px; margin: 8px 0; border-radius: 10px; background: rgba(41,216,200,0.18); font-size: 16px; line-height: 1.7; }
.trial table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.trial td, .trial th { text-align: right; padding: 2px 6px; border-bottom: 1px solid rgba(255,255,255,0.1); }
.trial tr.mine { color: #ffd23c; font-weight: 700; }
.trial-bar { position: absolute; top: 14px; left: 50%; transform: translateX(-50%); background: var(--panel); padding: 6px 18px; border-radius: 10px; font-size: 20px; font-weight: 700; white-space: nowrap; font-variant-numeric: tabular-nums; }
`;

export class TimeTrial {
  private saved: Saved;
  private panel: HTMLElement | null = null; // the result, after the goal
  private bar = document.createElement('div');
  private run: Run | null = null;
  private countdown = 0;
  private markers = new THREE.Group();

  constructor(private game: Game, root: HTMLElement) {
    this.saved = loadCourses();
    const style = document.createElement('style');
    style.textContent = CSS;
    this.bar.className = 'trial-bar hidden';
    root.append(style, this.bar);
    game.scene.add(this.markers);
  }

  /** The result is up: the town holds still. */
  get open() {
    return !!this.panel;
  }
  private course() {
    return this.saved.courses.find((c) => c.id === this.run?.course);
  }

  /** Before the page goes to the next map. */
  save() {
    if (this.run) sessionStorage.setItem(RUN, JSON.stringify(this.run));
  }

  /** After loading: go on with a run that was carried over, or begin one whose start is in this map. */
  resume(arrived: boolean) {
    const text = sessionStorage.getItem(RUN);
    sessionStorage.removeItem(RUN);
    if (!arrived || !text) return; // loaded any other way, a run is over
    const run = JSON.parse(text) as Run;
    if (!this.saved.courses.some((c) => c.id === run.course)) return;
    this.run = run;
    setActive(this.course()!);
    if (run.armed) this.ready();
    this.mark();
  }

  private ready() {
    const p = this.game.player;
    this.run = { course: this.run!.course, elapsed: 0 };
    p.damage = 0;
    if (p.vehicle) p.vehicle.damage = 0;
    this.countdown = 3;
  }

  /** Take a car to the start again and count down. */
  private again(c: Course) {
    const g = this.game, s = c.start;
    this.close();
    if (s.cell !== CELL_ID) return goToStart(c, g.env.time, g.env.weather);
    this.run = { course: c.id, elapsed: 0 };
    setActive(c);
    g.warpTo(s.x, s.z, s.heading, c.kind, s.rise);
    this.ready();
    this.mark();
  }

  abort(why: string) {
    if (!this.run) return;
    this.run = null;
    setActive(null);
    this.countdown = 0;
    this.mark();
    this.game.hud.notify(why, 'warn');
  }

  /** Every step of play, after the controls are read and before the cars move. */
  update(dt: number) {
    const c = this.course(), car = this.game.player.vehicle;
    this.bar.classList.toggle('hidden', !c || !this.run);
    if (!c || !this.run) return;
    if (this.countdown > 0) {
      this.countdown -= dt;
      if (car) {
        car.throttle = car.steer = car.vx = car.vz = 0;
        car.handbrake = true;
      }
      this.bar.textContent = this.countdown > 0 ? `スタートまで ${Math.ceil(this.countdown)}` : 'スタート！';
      return;
    }
    this.run.elapsed += dt;
    const p = this.game.player, pos = car?.pos ?? p.pos, goal = here(c.goal);
    const left = Math.hypot(goal.x - pos.x, goal.z - pos.z);
    this.bar.textContent = `${clock(this.run.elapsed)} ・ ダメージ ${Math.floor(p.damage)}% ・ ${c.goal.spot ? `ゴール（${c.goal.spot}）` : 'ゴール'}まで ${length(left)}`;
    if (car && left < REACH && Math.abs(pos.y - this.game.city.groundHeight(pos.x, pos.z) - c.goal.rise) < 4) this.finish(c);
  }

  private finish(c: Course) {
    const r: Result = { time: this.run!.elapsed, damage: Math.floor(this.game.player.damage), date: new Date().toISOString() };
    c.records = [...c.records, r].sort((a, b) => score(a) - score(b)).slice(0, 10);
    if (!saveCourses(this.saved)) this.game.hud.notify('記録を保存できませんでした', 'warn');
    this.run = null;
    setActive(null);
    this.bar.classList.add('hidden');
    this.mark();
    this.show(c, r);
  }

  /** A pillar on the goal of the run. */
  private mark() {
    for (const m of [...this.markers.children]) this.markers.remove(m);
    const c = this.course();
    if (!c) return;
    const { x, z } = here(c.goal), d = this.game.city.data;
    if (Math.abs(x) > d.hx || Math.abs(z) > d.hz) return;
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(3, 3, 14, 20, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffd23c, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
    );
    mesh.position.set(x, this.game.city.groundHeight(x, z) + c.goal.rise + 7, z);
    this.markers.add(mesh);
  }

  /** The start and the goal of the run, for the whole map. */
  pins(): Pin[] {
    const c = this.course();
    if (!c || !this.run) return [];
    return ([['スタート', c.start, '#0a8f86'], ['ゴール', c.goal, '#d18b00']] as const).map(([text, p, color]) => ({ ...here(p), color, label: `${text}: ${pointName(p)}` }));
  }

  blips(out: Blip[]) {
    const c = this.course();
    if (c) out.push({ ...here(c.goal), color: '#ffd23c', shape: 'diamond', size: 6, clampEdge: true });
  }

  /** The result, with the ranking of the course. */
  private show(c: Course, mine: Result) {
    const rank = c.records.indexOf(mine) + 1;
    const rows = c.records
      .map((r, i) => `<tr class="${r === mine ? 'mine' : ''}"><td>${i + 1}</td><td>${clock(score(r))}</td><td>${clock(r.time)}</td><td>${r.damage}%</td><td>${new Date(r.date).toLocaleDateString('ja-JP')}</td></tr>`)
      .join('');
    this.panel = document.createElement('div');
    this.panel.className = 'trial';
    this.panel.innerHTML = `<div>
      <h2>ゴール！</h2>
      ${esc(courseName(c))}
      <div class="result">記録 <b>${clock(score(mine))}</b>（タイム ${clock(mine.time)} ＋ ダメージ ${mine.damage}% = ${mine.damage}秒）<br>${rank ? `このコースの ${rank} 位です。` : '10位以内には届きませんでした。'}</div>
      <table><tr><th>順位</th><th>記録</th><th>タイム</th><th>ダメージ</th><th>日付</th></tr>${rows}</table>
      <button class="go">もう一度挑戦</button><button class="close">閉じる (Esc)</button>
    </div>`;
    this.bar.parentElement!.append(this.panel);
    this.panel.querySelector<HTMLButtonElement>('.go')!.onclick = () => this.again(c);
    this.panel.querySelector<HTMLButtonElement>('.close')!.onclick = () => this.close();
    this.game.input.unlock();
    this.game.audio.setPaused(true);
  }

  close() {
    if (!this.panel) return;
    this.panel.remove();
    this.panel = null;
    this.game.audio.setPaused(false);
    this.game.input.lock();
  }
}
