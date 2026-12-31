/**
 * Races of a LAN game: gathered for on the title screen (see lobby.ts). Once all are in the game, they are put by the
 * start and counted down. The server keeps who is in what and who came in when. A record is
 * the time plus a second for every per cent of damage, as in the time trials.
 */
import * as THREE from '../engine';
import type { Game } from '../Game';
import type { Input } from '../core/Input';
import type { Blip, Pin } from '../ui/Hud';
import { clock, courseName, here, length, pointName, type Course } from '../world/courses';
import { playerName, type Others } from './multi';
import { arrivedAtRace } from './lobby';
import { levelName, setRaceLevel } from '../core/damageLevel';

const REACH = 9; // metres from the goal that count as there
const RUN = 'citymap.raceRun'; // a race under way, while the page goes to the next map
const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

interface Entry {
  name: string;
  cell: string;
  course: Course;
  state: 'open' | 'starting' | 'running';
  members: { id: number; name: string; color: number; ready: boolean }[];
  results: { id: number; name: string; color: number; time?: number; damage?: number; retired?: boolean }[];
}

export class Race {
  private mine: Entry | null = null; // the race one is in, or was last
  private run: { course: Course; goAt: number } | null = null;
  private panel: HTMLElement | null = null; // the standings
  private bar = document.createElement('div');
  private box = document.createElement('div'); // who is waiting, and what can be done
  private marker = new THREE.Group();
  private askedAt = 0; // when the question at the edge of the map came up
  private fresh = false; // just connected: the first list of races is still to come

  constructor(private game: Game, private net: Others, private root: HTMLElement) {
    this.bar.className = 'trial-bar hidden';
    this.box.style.cssText = 'position:absolute;right:14px;top:70px;max-width:280px;background:rgba(14,16,28,0.85);border-radius:10px;padding:10px 14px;font-size:14px;line-height:1.7;pointer-events:auto;display:none';
    this.box.onclick = (e) => {
      const what = (e.target as HTMLElement).dataset.do;
      if (what === 'leave') this.leave();
      else if (what === 'results') this.show();
    };
    root.append(this.bar, this.box);
    game.scene.add(this.marker);
    net.onRace = (m) => this.hear(m);
  }

  get open() {
    return !!this.panel;
  }
  get running() {
    return !!this.run;
  }
  private get waiting() {
    const m = this.mine;
    return m && m.state !== 'running' && m.members.some((c) => c.id === this.net.id) ? m : null;
  }

  /** Before the question at the edge of the map: the clock stops for it, and for loading the next map. */
  save() {
    if (!this.run) return;
    this.askedAt = Date.now();
    sessionStorage.setItem(RUN, JSON.stringify({ course: this.run.course, elapsed: (this.askedAt - this.run.goAt) / 1000, mine: this.mine }));
  }

  /** Not going to the next map after all. */
  stay() {
    if (this.run && this.askedAt) this.run.goAt += Date.now() - this.askedAt;
    this.askedAt = 0;
    sessionStorage.removeItem(RUN);
  }

  /** After loading: go on with a race carried over from the map next door. */
  resume(arrived: boolean) {
    const text = sessionStorage.getItem(RUN);
    sessionStorage.removeItem(RUN);
    if (!arrived || !text) return;
    const kept = JSON.parse(text);
    this.mine = kept.mine;
    this.run = { course: kept.course, goAt: Date.now() - kept.elapsed * 1000 };
    setRaceLevel(kept.course.level ?? 'normal');
    this.mark();
    this.paint();
  }

  private hear(m: any) {
    if (m.t === 'hi') {
      this.fresh = true;
      arrivedAtRace();
      this.net.tell({ t: 'race-ready' }); // the server takes it only if a race of ours is starting
      // the game may have been entered without a click, and sound waits for one
      for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, () => this.game.audio.init(), { once: true });
    }
    else if (m.t === 'gone') {
      // the server is lost: there is no race any more
      this.mine = null;
      this.stop();
    } else if (m.t === 'race-error') this.game.hud.notify(m.text, 'warn');
    else if (m.t === 'race-start') this.start(m.course, m.grid);
    else if (m.t === 'races') {
      const list: Entry[] = m.list;
      const now = list.find((r) => r.members.some((c) => c.id === this.net.id));
      // the page was loaded afresh in the middle of a race (not by going to the next map): that is giving it up
      if (this.fresh && now?.state === 'running' && !this.run && !now.results.some((r) => r.id === this.net.id)) this.net.tell({ t: 'race-leave' });
      this.fresh = false;
      if (!now && this.run) {
        this.mine = null;
        this.stop();
        this.game.hud.notify('レースから外れました。', 'warn');
      }
      if (now) this.mine = now;
      else if (this.mine) {
        // finished and gone from the server: keep its results; otherwise one has left it
        const last = list.find((r) => r.name === this.mine!.name);
        if (this.mine.state !== 'running' || (last?.state === 'running' && !last.results.some((r) => r.id === this.net.id))) this.mine = null;
      }
    }
    this.paint();
  }

  /** One has reached the goal of the race last run: its results can be looked at. */
  private get finished() {
    return !this.run && !!this.mine?.results.some((r) => r.id === this.net.id && !r.retired);
  }

  /** The box: the members before the start, a way out during, the results after the goal. */
  private paint() {
    const w = this.waiting;
    this.box.style.display = w || this.run || this.finished ? '' : 'none';
    const button = (what: string, label: string) => `<button data-do="${what}" style="font:inherit;color:#fff;background:rgba(255,255,255,0.16);border:0;border-radius:8px;padding:5px 12px;margin:6px 6px 0 0;cursor:pointer">${label}</button>`;
    if (w) {
      this.box.innerHTML = `<b>レース「${esc(w.name)}」</b><br>全員の読み込みを待っています（${w.members.filter((c) => c.ready).length} / ${w.members.length}）<br>
        参加: ${w.members.map((c) => esc(c.name)).join('、')}<br>${button('leave', '抜ける (Backspace)')}`;
    } else if (this.run) this.box.innerHTML = button('leave', 'リタイア (Backspace)');
    else if (this.finished) this.box.innerHTML = button('results', 'レース結果 (L)');
    this.fill();
  }

  private leave() {
    if (this.run) return this.retire('リタイアしました。');
    if (!this.waiting) return;
    this.net.tell({ t: 'race-leave' });
    this.mine = null;
    this.game.hud.notify('レースから抜けました。');
    this.paint();
  }

  /** The standings of the race one is, or was last, in. */
  show() {
    if (this.panel || this.mine?.state !== 'running') return;
    const panel = (this.panel = document.createElement('div'));
    panel.className = 'trial';
    panel.innerHTML = '<div><h2>レース</h2><div class="rows"></div><button class="go">最初の画面へ</button><button class="close">閉じる (Esc)</button></div>';
    panel.querySelector<HTMLButtonElement>('.go')!.onclick = () => location.reload();
    panel.querySelector<HTMLButtonElement>('.close')!.onclick = () => this.close();
    this.root.append(panel);
    this.fill();
    this.game.input.unlock();
  }

  close() {
    if (!this.panel) return;
    this.panel.remove();
    this.panel = null;
    this.game.input.lock();
  }

  private fill() {
    const r = this.mine;
    if (!this.panel || !r) return;
    const score = (x: Entry['results'][number]) => (x.retired ? Infinity : x.time! + x.damage!);
    const done = [...r.results].sort((a, b) => score(a) - score(b));
    const going = r.members.filter((c) => !r.results.some((x) => x.id === c.id));
    this.panel.querySelector('.rows')!.innerHTML = `<div class="result">「${esc(r.name)}」${going.length ? '' : ' 最終結果'}<br>${esc(courseName(r.course))}<br>ダメージ: ${levelName(r.course.level)}</div>
      <table><tr><th>順位</th><th>名前</th><th>記録</th><th>タイム</th><th>ダメージ</th></tr>${done
        .map((x, i) => `<tr class="${x.id === this.net.id ? 'mine' : ''}">${x.retired ? `<td>-</td><td>${esc(x.name)}</td><td colspan="3">リタイア</td>` : `<td>${i + 1}</td><td>${esc(x.name)}</td><td>${clock(score(x))}</td><td>${clock(x.time!)}</td><td>${x.damage}%</td>`}</tr>`)
        .join('')}${going.map((c) => `<tr><td></td><td>${esc(c.name)}</td><td colspan="3">走行中</td></tr>`).join('')}</table>`;
  }

  private start(course: Course, grid: number) {
    const g = this.game;
    this.close();
    if (g.state === 'paused') g.resume();
    g.trial.abort('レースが始まるので、タイムトライアルをやめました。');
    g.toGrid(g.startPlace(grid, course.start), this.net.color);
    this.run = { course, goAt: Date.now() + 3000 };
    setRaceLevel(course.level ?? 'normal');
    this.mark();
  }

  private stop() {
    this.run = null;
    setRaceLevel(null);
    this.bar.classList.add('hidden');
    this.mark();
    this.paint();
  }

  retire(why: string) {
    if (!this.run) return;
    this.mine = null;
    this.stop();
    this.net.tell({ t: 'race-leave' });
    this.game.hud.notify(why, 'warn');
  }

  /** Every step of play, after the controls are read and before the cars move. */
  update(input: Input) {
    if (input.wasPressed('Backspace')) this.leave();
    if (input.wasPressed('KeyL') && this.finished) this.show();
    const run = this.run;
    if (!run) return;
    const p = this.game.player, car = p.vehicle, left = (run.goAt - Date.now()) / 1000, goal = here(run.course.goal);
    this.bar.classList.remove('hidden');
    if (left > 0) {
      if (car) {
        car.throttle = car.steer = car.vx = car.vz = 0;
        car.handbrake = true;
      }
      p.damage = 0;
      this.bar.textContent = `スタートまで ${Math.ceil(left)}`;
      return;
    }
    const pos = car?.pos ?? p.pos, away = Math.hypot(goal.x - pos.x, goal.z - pos.z);
    this.bar.textContent = `${clock(-left)} ・ ダメージ ${Math.floor(p.damage)}% ・ ゴール（${pointName(run.course.goal)}）まで ${length(away)}`;
    if (!car || away >= REACH || Math.abs(pos.y - this.game.city.groundHeight(pos.x, pos.z)) >= 4) return;
    this.net.tell({ t: 'race-done', time: -left, damage: Math.floor(p.damage) });
    this.stop();
    this.game.hud.notify('ゴール！');
    this.show();
  }

  /** A pillar on the goal of the race. */
  private mark() {
    for (const m of [...this.marker.children]) this.marker.remove(m);
    if (!this.run) return;
    const { x, z } = here(this.run.course.goal), d = this.game.city.data;
    if (Math.abs(x) > d.hx || Math.abs(z) > d.hz) return; // in another map
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(3, 3, 14, 20, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffd23c, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
    );
    mesh.position.set(x, this.game.city.groundHeight(x, z) + 7, z);
    this.marker.add(mesh);
  }

  blips(out: Blip[]) {
    if (this.run) out.push({ ...here(this.run.course.goal), color: '#ffd23c', shape: 'diamond', size: 6, clampEdge: true });
  }

  pins(): Pin[] {
    if (!this.run) return [];
    const { start, goal } = this.run.course;
    return [{ ...here(start), color: '#0a8f86', label: `スタート: ${pointName(start)}` }, { ...here(goal), color: '#d18b00', label: `ゴール: ${pointName(goal)}` }];
  }
}
