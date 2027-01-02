import { IS_IOS, LOW_MEM_DEVICE } from '../engine';
import { City } from '../world/City';
import { usesPlateau } from '../world/WorldData';
import { CELL_ID, CELL_NAME, cellUrl } from '../world/cells';
import { MULTI, playerName, setPlayerName } from '../net/multi';
import { raceChoice } from '../net/lobby';
import { DAMAGE_LEVELS, ownLevel, setOwnLevel } from '../core/damageLevel';
import { openJapanPicker } from './japanPicker';
import { DISTANCES, addCourse, courseName, goToStart, length, loadCourses, randomCourse, saveCourses, setActive } from '../world/courses';
import { GRAPHICS_LEVELS, GRAPHICS_LABEL, GraphicsLevel, savedLevel, saveLevel } from '../core/Graphics';

export interface HudState {
  clock: string;
  weather: string;
  district: string;
  speedKmh: number | null;
  carName: string;
  gear: string; // the gear a car is in, or '' when there is none to show
  damage: number | null; // of the car driven, per cent
  flying: boolean; // the damage is that of an aircraft, not of a car
  hurt: number; // of the player, per cent; goes on past 100
  fps: number;
}
/** A named mark on the whole map, in the metres of this cell. */
export interface Pin {
  x: number;
  z: number;
  color: string;
  label: string;
}

export interface Blip {
  x: number;
  z: number;
  color: string;
  shape: 'dot' | 'square' | 'diamond';
  size?: number;
  clampEdge?: boolean;
}

const CONTROLS: [string, string][] = [
  ['W A S D', '移動 / アクセル・ブレーキ・ハンドル'],
  ['マウス', 'カメラ操作'],
  ['C（パッド: 右スティック押し込み）', '1人称 / 3人称の切り替え'],
  ['Shift', '走る'],
  ['Space', 'ジャンプ / ハンドブレーキ'],
  ['E', '車に乗る・降りる（観覧車も）'],
  ['ヘリ: Space / Shift', '上昇 / 下降（W A S D で飛行）'],
  ['旅客機: W / S ・ Space / Shift', '加速 / 減速 ・ 機首上げ / 下げ'],
  ['パッド: 左 / 右スティック', '移動・ハンドル / 視点'],
  ['パッド: RT / LT / RB', 'アクセル / ブレーキ / バック'],
  ['パッド: Y / X（キー: R / F）', 'シフトアップ / ダウン'],
  ['パッド: LB ・ Start', '乗り降り ・ 一時停止'],
  ['パッド: A ・ B', 'ジャンプ・車のブレーキ・上昇 ・ 走る・下降'],
  ['M（パッド: Back）', 'マップ全体と現在地の表示'],
  ['V（パッド: 十字キー上）', '写真を保存'],
  ['T / Y', '時間を進める / 天候切替'],
  ['ESC / P', '一時停止・操作確認'],
  ['タッチ操作', '左半分: 移動スティック / 右半分: 視点 / ボタン'],
];

const el = (tag: string, cls = '', html = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

type Backend = 'webgpu' | 'webgl2';
type GraphicsChoice = { level: () => GraphicsLevel; set: (l: GraphicsLevel) => void };

function controlsHtml() {
  return (
    '<div class="keys">' + CONTROLS.map(([k, v]) => `<div><b>${k}</b><span>${v}</span></div>`).join('') + '</div>' +
    '<div class="credits">地図データ © OpenStreetMap contributors ／ 航空写真・標高: 国土地理院（地理院タイル）' +
    (usesPlateau ? ' ／ 建物: 国土交通省 PLATEAU を加工して作成' : '') +
    '</div>'
  );
}
// the drawing engine can only be chosen on the title screen (`engines`): changing it loads the page again
function graphicsRow(backend: Backend, graphics: GraphicsChoice | null, notify: (text: string) => void, engines = true) {
  const wrap = el('div', '');
  const row = el('div', 'gfx', '<span>グラフィック</span>');
  const buttons = GRAPHICS_LEVELS.map((l) => {
    const b = el('button', '', GRAPHICS_LABEL[l]) as HTMLButtonElement;
    b.onclick = () => {
      graphics?.set(l);
      paint();
    };
    row.append(b);
    return b;
  });
  const paint = () => buttons.forEach((b, i) => b.classList.toggle('on', GRAPHICS_LEVELS[i] === graphics?.level()));
  paint();

  const apiRow = el('div', 'gfx', '<span>描画エンジン</span>');
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
  for (const [id, label] of [['webgpu', IS_IOS ? 'WebGPU (試験)' : 'WebGPU (優先)'], ['webgl2', 'WebGL2']] as const) {
    const b = el('button', backend === id ? 'on' : '', label) as HTMLButtonElement;
    b.onclick = () => {
      if (backend === id) return;
      const u = new URL(location.href);
      if (id === 'webgpu') {
        if (!hasWebGpu) {
          notify('この環境は WebGPU 非対応のため WebGL2 で動作しています');
          return;
        }
        if (IS_IOS) {
          u.searchParams.set('backend', 'webgpu');
          location.href = u.toString();
        } else if (u.searchParams.get('backend')?.toLowerCase() === 'webgl2') {
          u.searchParams.delete('backend');
          location.href = u.toString();
        } else {
          notify('この環境はハードウェア WebGPU 非対応のため WebGL2 で動作しています');
        }
      } else {
        u.searchParams.set('backend', 'webgl2');
        location.href = u.toString();
      }
    };
    apiRow.append(b);
  }

  wrap.append(
    row,
    ...(engines ? [apiRow] : []),
    el('div', 'gfx-note', 'ローポリ: 軽量 ／ 高精細: 滑らかなモデル・反射・ブルーム（標準） ／ 最高: さらに高解像度。WebGPU 非対応環境は自動で WebGL2 へ切替。'),
  );
  return wrap;
}
function button(label: string, alt: boolean, fn: () => void) {
  const b = el('button', 'btn' + (alt ? ' alt' : ''), label) as HTMLButtonElement;
  b.onclick = fn;
  return b;
}

/** Opens the map of Japan to choose what to play on; choosing reloads the page with it. */
function cellRow() {
  const b = el('button', 'btn alt cells', `マップ選択（今: ${CELL_NAME}）`) as HTMLButtonElement;
  b.onclick = () => openJapanPicker((p) => (location.href = cellUrl(p.id, p.name)));
  return b;
}

/**
 * The start button and the time trial switch of the title screen. With the switch on, choose a distance for a course at
 * random on the maps that are here; the start button then starts at it. `go` is what the start button does.
 */
function trialRow(start: () => void) {
  const wrap = el('div', ''), buttons = el('div', 'starts'), body = el('div', 'trial-pick hidden'), found = el('div', '');
  let picked: Awaited<ReturnType<typeof randomCourse>> = null;
  let races: ReturnType<typeof raceChoice> | null = null; // in a LAN game, in place of the distances
  const open = button('タイムトライアル OFF', true, () => {
    const on = !body.classList.toggle('hidden');
    open.textContent = `タイムトライアル ${on ? 'ON' : 'OFF'}`;
    open.classList.toggle('on', on);
    open.setAttribute('aria-pressed', String(on));
    if (!on) {
      races?.leave();
      setActive(null);
      picked = null;
      found.textContent = '';
    }
  });
  open.setAttribute('aria-pressed', 'false');
  const distances = el('div', 'gfx', '<span>距離</span>');
  const choose = async (metres: number) => {
    for (const b of distances.querySelectorAll('button')) b.disabled = true;
    found.textContent = 'コースを選んでいます…';
    setActive(null);
    picked = null;
    const course = await randomCourse(metres, 'prius');
    for (const b of distances.querySelectorAll('button')) b.disabled = false;
    if (!course) return void (found.textContent = `ダウンロードしてある地図の中に、約${length(metres)}のコースが見つかりませんでした。`);
    if (body.classList.contains('hidden')) return; // switched off meanwhile
    picked = course;
    setActive(course); // for the map picker to show
    found.textContent = courseName(course);
  };
  for (const m of DISTANCES) {
    const b = el('button', '', m < 1000 ? `約${m}m` : `約${m / 1000}km`) as HTMLButtonElement;
    b.onclick = () => choose(m);
    distances.append(b);
  }
  const go_ = button('スタート', false, () => go());
  const waiting = (on: boolean) => {
    go_.textContent = on ? '開始待ち…' : 'スタート';
    go_.disabled = on;
    if (on) found.textContent = '';
  };
  if (MULTI) body.append((races = raceChoice(start, waiting)).wrap, found);
  else body.append(distances, found);
  const go = () => {
    if (body.classList.contains('hidden')) {
      races?.leave(); // just driving about
      return start();
    }
    if (races) return void (found.textContent = races.start());
    if (!picked) return void (found.textContent ||= '距離を選んでください。');
    const saved = loadCourses();
    addCourse(saved, picked);
    saveCourses(saved);
    goToStart(picked);
  };
  buttons.append(go_, open);
  wrap.append(buttons, body);
  return { wrap, go };
}

/**
 * How much damage there is (for driving about, and for a race one makes) and, when playing together, the name the
 * others see over this player: on one line, the damage at the right.
 */
function playerRow() {
  const row = el('div', 'gfx');
  const style = 'font:inherit;padding:6px 10px;border-radius:8px;border:0';
  if (MULTI) {
    const input = document.createElement('input');
    input.maxLength = 12;
    input.value = playerName();
    input.placeholder = '名前を入力';
    input.style.cssText = `${style};width:12em`;
    input.oninput = () => setPlayerName(input.value.trim());
    row.append(el('span', '', '名前（LAN 対戦）'), input);
  }
  const label = el('span', '', 'ダメージ');
  label.style.marginLeft = 'auto';
  const select = document.createElement('select');
  select.style.cssText = style;
  for (const l of DAMAGE_LEVELS) select.add(new Option(l.name, l.id));
  select.value = ownLevel();
  select.onchange = () => {
    setOwnLevel(select.value);
    window.dispatchEvent(new Event('damagelevel')); // a race being gathered for takes it over
  };
  row.append(label, select);
  return row;
}

/** The title screen. It needs no map, so nothing of the town is loaded until Start is pressed. */
export function showTitle(root: HTMLElement, onStart: () => void) {
  const q = new URLSearchParams(location.search).get('backend')?.toLowerCase();
  const backend: Backend = q === 'webgl2' ? 'webgl2' : q === 'webgpu' || (!IS_IOS && 'gpu' in navigator) ? 'webgpu' : 'webgl2';
  let level = savedLevel();
  const overlay = el('div', 'overlay title-screen');
  const card = el('div', 'card', `<h1 class="title">CITY MAP</h1>`);
  const note = el('div', 'gfx-note');
  let done = false;
  const start = () => {
    if (done) return;
    done = true;
    setActive(null); // not a time trial after all
    overlay.remove();
    onStart();
  };
  const trial = trialRow(start);
  card.append(
    playerRow(),
    trial.wrap,
    cellRow(),
    graphicsRow(backend, { level: () => level, set: (l) => saveLevel((level = l)) }, (text) => (note.textContent = text)),
    note,
  );
  card.insertAdjacentHTML('beforeend', controlsHtml());
  overlay.append(card);
  root.append(overlay);
  // a controller's A or Start begins too
  let was = true; // a button still held from the page before does not count
  const poll = () => {
    if (done) return;
    if (document.querySelector('.japan')) return void requestAnimationFrame(poll); // choosing a place
    const held = Array.from(navigator.getGamepads?.() ?? []).some((p) => p?.buttons[0]?.pressed || p?.buttons[9]?.pressed);
    if (held && !was) trial.go();
    if (done) return;
    was = held;
    requestAnimationFrame(poll);
  };
  poll();
}

export class Hud {
  private clock = el('div', 'clock');
  private hurt = el('div', 'hurt');
  private fps = el('div', 'fps');
  private map = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private district = el('div', 'district');
  private br = el('div', 'hud-br hidden');
  private speed = el('div', 'speed');
  private carName = el('div', 'carname');
  private gear = el('div', 'gear');
  private damage = el('div', 'damage', '<span></span><div class="bar"><div></div></div>');
  private prompt = el('div', 'prompt hidden');
  private notes = el('div', 'notes');
  private overlay = el('div', 'overlay hidden');
  private hudRoot = el('div');
  private last: Partial<HudState> = {};
  private mapImg = document.createElement('canvas');
  private photo = document.createElement('canvas'); // the aerial photo as it is, for the whole-map view
  private bigMap = el('div', 'bigmap hidden');
  private promptText: string | null = null;

  constructor(root: HTMLElement, private city: City) {
    const tr = el('div', 'hud-tr');
    tr.append(this.clock, this.hurt);
    const bl = el('div', 'hud-bl');
    this.map.className = 'minimap';
    this.map.width = this.map.height = 200;
    this.ctx = this.map.getContext('2d')!;
    bl.append(this.map, this.district);
    this.br.append(this.speed, this.gear, this.carName, this.damage);
    this.hudRoot.append(this.fps, tr, bl, this.br, this.prompt, this.notes);
    root.append(this.hudRoot, this.bigMap, this.overlay);
    // minimap base: the aerial photo with the road network drawn over it
    const d = city.data, mw = LOW_MEM_DEVICE ? 512 : 1024, mh = Math.round((mw * d.hz) / d.hx), k = mw / (2 * d.hx);
    this.mapImg.width = mw;
    this.mapImg.height = mh;
    const mc = this.mapImg.getContext('2d')!;
    this.photo.width = mw;
    this.photo.height = mh;
    this.photo.getContext('2d')!.drawImage(d.ground, 0, 0, mw, mh);
    mc.drawImage(d.ground, 0, 0, mw, mh);
    mc.fillStyle = 'rgba(18,22,30,0.38)';
    mc.fillRect(0, 0, mw, mh);
    mc.lineCap = mc.lineJoin = 'round';
    for (const pass of [0, 1])
      for (const e of d.edges) {
        if (e.k > 5 || (pass === 0) !== e.k > 2) continue;
        mc.strokeStyle = e.k <= 2 ? 'rgba(255,255,255,0.92)' : 'rgba(225,228,232,0.55)';
        mc.lineWidth = Math.max(1.4, e.w * k * (e.k <= 2 ? 1 : 0.8));
        mc.beginPath();
        for (let i = 0; i < e.pts.length; i += 2) mc[i ? 'lineTo' : 'moveTo']((e.pts[i] + d.hx) * k, (e.pts[i + 1] + d.hz) * k);
        mc.stroke();
      }
  }

  setVisible(v: boolean) {
    this.hudRoot.classList.toggle('hidden', !v);
  }

  update(s: HudState) {
    const L = this.last;
    if (L.clock !== s.clock || L.weather !== s.weather) this.clock.textContent = `${s.clock}  ·  ${s.weather}`;
    if (L.district !== s.district) this.district.textContent = s.district;
    const inCar = s.speedKmh !== null;
    if ((L.speedKmh !== null && L.speedKmh !== undefined) !== inCar) this.br.classList.toggle('hidden', !inCar);
    if (inCar) {
      if (L.speedKmh !== s.speedKmh) this.speed.innerHTML = `${s.speedKmh}<small>km/h</small>`;
      if (L.carName !== s.carName) this.carName.textContent = s.carName;
      if (L.gear !== s.gear) this.gear.textContent = s.gear;
      if (L.damage !== s.damage || L.flying !== s.flying) {
        this.damage.classList.toggle('hidden', s.damage === null); // on foot there is none
        const d = s.damage ?? 0, fill = this.damage.querySelector<HTMLElement>('.bar > div')!;
        this.damage.firstElementChild!.textContent = `${s.flying ? '機体' : '車'}のダメージ ${d}%`;
        fill.style.width = `${d}%`;
        fill.style.background = d >= 80 ? '#ff4a3a' : d >= 50 ? '#ff9a2e' : '#ffd23c';
      }
    }
    if (L.hurt !== s.hurt) {
      this.hurt.textContent = `あなたのダメージ ${s.hurt}%`;
      this.hurt.style.color = s.hurt >= 80 ? '#ff4a3a' : s.hurt >= 50 ? '#ff9a2e' : '';
    }
    if (L.fps !== s.fps) this.fps.textContent = `${s.fps} FPS · ${this.backend === 'webgpu' ? 'WebGPU' : 'WebGL2'}`;
    this.last = { ...s };
  }

  setPrompt(key: string | null, text = '') {
    const t = key ? key + '|' + text : null;
    if (t === this.promptText) return;
    this.promptText = t;
    this.prompt.classList.toggle('hidden', !key);
    if (key) this.prompt.innerHTML = `<b>${key}</b>${text}`;
  }

  notify(text: string, kind: '' | 'warn' | 'good' = '') {
    const n = el('div', 'note ' + kind, text);
    this.notes.prepend(n);
    while (this.notes.children.length > 5) this.notes.lastChild!.remove();
    setTimeout(() => n.remove(), 5200);
  }



  /** Set by the game: active GPU backend ('webgpu' | 'webgl2'). */
  backend: 'webgpu' | 'webgl2' = 'webgl2';
  /** Set by the game: current graphics quality and how to change it. */
  graphics: { level: () => GraphicsLevel; set: (l: GraphicsLevel) => void } | null = null;
  showPause(onResume: () => void, onRestart: () => void, stats: string) {
    const card = el('div', 'card', `<h1 class="title" style="font-size:44px">PAUSE</h1><div class="subtitle">${stats}</div>`);
    card.append(button('再開', false, onResume), button('最初から', true, onRestart));
    card.append(cellRow());
    card.append(graphicsRow(this.backend, this.graphics, (text) => this.notify(text, 'warn'), false));
    card.insertAdjacentHTML('beforeend', controlsHtml());
    this.overlay.innerHTML = '';
    this.overlay.append(card);
    this.overlay.classList.remove('hidden');
  }
  hideOverlay() {
    this.overlay.classList.add('hidden');
  }
  get overlayOpen() {
    return !this.overlay.classList.contains('hidden');
  }

  /** The whole cell from the air, north up, with an arrow where the player is and which way they face. */
  showMap(px: number, pz: number, heading: number, pins: Pin[] = []) {
    const { hx, hz } = this.city.data, canvas = document.createElement('canvas');
    const w = (canvas.width = this.photo.width), h = (canvas.height = this.photo.height), ctx = canvas.getContext('2d')!;
    ctx.drawImage(this.photo, 0, 0);
    const k = w / 1000;
    ctx.save();
    ctx.font = `bold ${26 * k}px sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const pin of pins) {
      // one off this map is shown at its edge, in the direction it lies from the player
      let dx = pin.x - px, dz = pin.z - pz, t = 1;
      const mx = hx * 0.97, mz = hz * 0.97;
      if (dx) t = Math.min(t, ((dx > 0 ? mx : -mx) - px) / dx);
      if (dz) t = Math.min(t, ((dz > 0 ? mz : -mz) - pz) / dz);
      t = Math.max(0, t);
      const x = ((px + dx * t + hx) / (2 * hx)) * w, y = ((pz + dz * t + hz) / (2 * hz)) * h;
      ctx.beginPath();
      ctx.arc(x, y, 14 * k, 0, 6.3);
      ctx.fillStyle = pin.color;
      ctx.fill();
      ctx.lineWidth = 3 * k;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      const text = t < 1 ? `${pin.label}（マップの外）` : pin.label;
      const tw = ctx.measureText(text).width, tx = x + 18 * k + tw > w ? x - 18 * k - tw : x + 18 * k;
      const ty = Math.max(18 * k, Math.min(h - 18 * k, y));
      ctx.lineWidth = 5 * k;
      ctx.strokeText(text, tx, ty);
      ctx.fillStyle = '#16181f';
      ctx.fillText(text, tx, ty);
    }
    ctx.restore();
    ctx.translate(((px + hx) / (2 * hx)) * w, ((pz + hz) / (2 * hz)) * h);
    ctx.lineWidth = 4 * k;
    ctx.strokeStyle = '#ff2d2d';
    ctx.beginPath();
    ctx.arc(0, 0, 30 * k, 0, 6.3);
    ctx.stroke();
    ctx.rotate(Math.atan2(Math.cos(heading), Math.sin(heading)) + Math.PI / 2);
    ctx.scale(k * 2.4, k * 2.4);
    ctx.fillStyle = '#ff2d2d';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    this.bigMap.replaceChildren(el('div', '', `${CELL_NAME}（上が北） ・ M で閉じる`), canvas);
    this.bigMap.classList.remove('hidden');
  }
  hideMap() {
    this.bigMap.classList.add('hidden');
  }
  get mapOpen() {
    return !this.bigMap.classList.contains('hidden');
  }

  /** Rotating minimap: camera-forward is up. */
  drawMinimap(px: number, pz: number, heading: number, camYaw: number, blips: Blip[], zoom: number) {
    const ctx = this.ctx, S = 200, c = S / 2;
    const scale = zoom;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#10141c';
    ctx.fillRect(0, 0, S, S);
    ctx.translate(c, c);
    ctx.rotate(camYaw);
    ctx.scale(scale, scale);
    ctx.translate(-px, -pz);
    const { hx: mapHx, hz: mapHz } = this.city.data;
    ctx.drawImage(this.mapImg, -mapHx, -mapHz, mapHx * 2, mapHz * 2);
    // blips are drawn in screen space so their size and shape stay constant
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const cs = Math.cos(camYaw), sn = Math.sin(camYaw);
    for (const b of blips) {
      const dx = (b.x - px) * scale, dz = (b.z - pz) * scale;
      let x = dx * cs - dz * sn, y = dx * sn + dz * cs;
      const d = Math.hypot(x, y), max = c - 8;
      if (d > max) {
        if (!b.clampEdge) continue;
        x *= max / d;
        y *= max / d;
      }
      const r = b.size ?? 5;
      ctx.fillStyle = b.color;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (b.shape === 'dot') ctx.arc(c + x, c + y, r, 0, 6.3);
      else if (b.shape === 'square') ctx.rect(c + x - r, c + y - r, r * 2, r * 2);
      else {
        ctx.moveTo(c + x, c + y - r - 2);
        ctx.lineTo(c + x + r, c + y);
        ctx.lineTo(c + x, c + y + r + 2);
        ctx.lineTo(c + x - r, c + y);
        ctx.closePath();
      }
      ctx.fill();
      ctx.stroke();
    }
    // player arrow
    const hx = Math.sin(heading), hz = Math.cos(heading);
    const ax = hx * cs - hz * sn, ay = hx * sn + hz * cs;
    ctx.translate(c, c);
    ctx.rotate(Math.atan2(ay, ax) + Math.PI / 2);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(6.5, 7);
    ctx.lineTo(0, 3.5);
    ctx.lineTo(-6.5, 7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // north marker
    const nx = -sn * (c - 10) * -1, ny = -cs * (c - 10);
    ctx.fillStyle = '#ff2d2d';
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = '#fff'; // an edge, so that red shows on the dark map
    ctx.lineWidth = 3;
    ctx.strokeText('N', c + nx, c + ny);
    ctx.fillText('N', c + nx, c + ny);
  }
}
