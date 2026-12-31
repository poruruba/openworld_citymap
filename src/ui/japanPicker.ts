/**
 * "Anywhere in Japan": a slippy map of GSI tiles to choose a 2 km square on. The dev server downloads its map data
 * (see vite.config.ts), after which it is played and edited like any other cell.
 */
import { CELL_ID, ORIGIN, PLACE_SIZE, cellUrl, latticeLat, latticeStep, placeId, squareAt, addressLines, type Place } from '../world/cells';
import { downloadMap, savedMaps } from '../world/saved';
import { active, courseName, lonLat, pointName } from '../world/courses';

const CSS = `
.japan { position: fixed; inset: 0; z-index: 100; display: flex; flex-direction: column; background: #10141c; color: #e8ecf2; font: 13px/1.5 "Yu Gothic UI", Meiryo, sans-serif; }
.japan-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; }
.japan button { font: inherit; color: #fff; background: #2a344c; border: 1px solid #3d4a6a; border-radius: 6px; padding: 5px 12px; cursor: pointer; }
.japan button.go { background: #3a6df0; border-color: #6f97ff; font-weight: bold; }
.japan button:disabled { opacity: 0.45; cursor: default; }
.japan-map { flex: 1; position: relative; min-height: 0; }
.japan canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; cursor: crosshair; }
.japan-zoom { position: absolute; right: 10px; top: 10px; display: flex; flex-direction: column; gap: 6px; }
.japan .japan-zoom button { width: 36px; height: 36px; padding: 0; font-size: 18px; }
.japan-credit { position: absolute; right: 4px; bottom: 2px; font-size: 11px; color: #111; background: rgba(255,255,255,0.8); padding: 0 6px; }
`;

const TILE = 256;
const JAPAN = { north: 46, south: 20, west: 122, east: 154 }; // as far as vite.config.ts accepts a place
/** Web Mercator, in pixels of zoom level 0. */
const project = (lat: number, lon: number): [number, number] => [
  ((lon + 180) / 360) * TILE,
  ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * TILE,
];
const unproject = (x: number, y: number): [number, number] => [
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / TILE))) * 180) / Math.PI,
  (x / TILE) * 360 - 180,
];

/** `from`: where to open it, if not on the map now being played or edited. */
export function openJapanPicker(go: (place: Place) => void, from?: { lat: number; lon: number }) {
  if (document.querySelector('.japan')) return;
  const root = document.createElement('div');
  root.className = 'japan';
  root.innerHTML = `<style>${CSS}</style>
    <div class="japan-bar">
      <b>マップ選択</b>
      <button class="go" disabled>この場所の地図をダウンロード</button>
      <button data-edit hidden>このマップを編集する</button>
      <button data-close>閉じる (Esc)</button>
      <span>格子の 1 マス（2km 四方）をクリックして選びます</span>
    </div>
    <div class="japan-map"><canvas></canvas><div class="japan-zoom"><button data-zoom="1">＋</button><button data-zoom="-1">－</button></div><div class="japan-credit">地理院タイル（国土地理院）</div></div>`;
  document.body.append(root);

  const canvas = root.querySelector('canvas')!, ctx = canvas.getContext('2d')!;
  const goButton = root.querySelector<HTMLButtonElement>('.go')!;
  const status = root.querySelector('span')!;
  const editButton = root.querySelector<HTMLButtonElement>('[data-edit]')!;
  // the editor is served by the dev server only, and on its own page the button above already does this
  const canEdit = import.meta.env.DEV && !location.pathname.endsWith('/editor.html');
  let zoom = 13;
  const [lat, lon] = CELL_ID.slice(1).split('_').map((v) => Number(v) / 1e5); // a map's id is its middle
  const centre = from ? squareAt(from.lat, from.lon) : { lat, lon };
  let [cx, cy] = project(centre.lat, centre.lon); // the middle of the map, zoom-0 pixels
  let chosen: { lat: number; lon: number } = centre; // the middle square to begin with
  /** The saved map `at` stands for, if it is one rather than a new spot. */
  const saved = (at: object) => places.find((p) => p === at);
  let places: Place[] = []; // the saved ones, once the list arrives
  let busy = false;
  const tiles = new Map<string, HTMLImageElement>();

  function draw() {
    const w = (canvas.width = canvas.clientWidth), h = (canvas.height = canvas.clientHeight), k = 2 ** zoom;
    const left = cx * k - w / 2, top = cy * k - h / 2;
    ctx.fillStyle = '#bcd4e6';
    ctx.fillRect(0, 0, w, h);
    for (let x = Math.floor(left / TILE); x * TILE < left + w; x++)
      for (let y = Math.floor(top / TILE); y * TILE < top + h; y++) {
        if (x < 0 || y < 0 || x >= k || y >= k) continue;
        const key = `${zoom}/${x}/${y}`;
        let img = tiles.get(key);
        if (!img) {
          img = new Image();
          img.onload = draw;
          img.src = `https://cyberjapandata.gsi.go.jp/xyz/pale/${key}.png`;
          tiles.set(key, img);
        }
        if (img.complete && img.naturalWidth) ctx.drawImage(img, Math.round(x * TILE - left), Math.round(y * TILE - top));
      }
    // the 2 km squares, see-through, all over Japan
    const at = (lat: number, lon: number) => {
      const [x, y] = project(lat, lon);
      return [x * k - left, y * k - top] as const;
    };
    const [north, west] = unproject(left / k, top / k), [south, east] = unproject((left + w) / k, (top + h) / k);
    // only the part of Japan that is in view
    const n = Math.min(north, JAPAN.north), s = Math.max(south, JAPAN.south), e = Math.min(east, JAPAN.east), west_ = Math.max(west, JAPAN.west);
    // zoomed out, 2 km is too fine to see: one square then stands for `group` x `group` of them
    const side2km = PLACE_SIZE / ((40075017 * Math.cos((ORIGIN.lat * Math.PI) / 180)) / (TILE * k));
    const group = 2 ** Math.max(0, Math.ceil(Math.log2(24 / side2km)));
    ctx.strokeStyle = 'rgba(40, 70, 170, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const line = (a: readonly [number, number], b: readonly [number, number]) => {
      ctx.moveTo(...(a as [number, number]));
      ctx.lineTo(...(b as [number, number]));
    };
    const rowOf = (lat: number) => Math.round(((lat - ORIGIN.lat) * 110920) / PLACE_SIZE);
    if (n > s && e > west_) {
      if (group === 1) {
        // close up: exactly the squares a click selects
        for (let row = rowOf(s) - 1; row <= rowOf(n) + 1; row++) {
          const lat = latticeLat(row), step = latticeStep(lat), half = (latticeLat(row + 1) - lat) / 2;
          const first = Math.floor((west_ - ORIGIN.lon) / step), last = Math.ceil((e - ORIGIN.lon) / step);
          for (let i = first; i <= last; i++) {
            const x0 = ORIGIN.lon + (i - 0.5) * step;
            line(at(lat + half, x0 + step), at(lat + half, x0)); // two sides of each square: the neighbours draw the others
            line(at(lat + half, x0), at(lat - half, x0));
          }
        }
      } else {
        const dLat = (group * PLACE_SIZE) / 110920, dLon = group * latticeStep(ORIGIN.lat);
        const lat0 = ORIGIN.lat - PLACE_SIZE / 2 / 110920, lon0 = ORIGIN.lon - latticeStep(ORIGIN.lat) / 2;
        for (let lat = lat0 + Math.ceil((s - lat0) / dLat) * dLat; lat <= n; lat += dLat) line(at(lat, west_), at(lat, e));
        for (let lon = lon0 + Math.ceil((west_ - lon0) / dLon) * dLon; lon <= e; lon += dLon) line(at(n, lon), at(s, lon));
      }
    }
    ctx.stroke();
    const square = (lat: number, lon: number, color: string, fill = '') => {
      const [x, y] = project(lat, lon);
      // metres per screen pixel at this latitude
      const side = PLACE_SIZE / ((40075017 * Math.cos((lat * Math.PI) / 180)) / (TILE * k));
      const s = Math.max(side, 8);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      if (fill) {
        ctx.fillStyle = fill; // see-through, so the map under it can still be read
        ctx.fillRect(x * k - left - s / 2, y * k - top - s / 2, s, s);
      }
      ctx.strokeRect(x * k - left - s / 2, y * k - top - s / 2, s, s);
    };
    for (const p of places) square(p.lat, p.lon, '#1a9c4a', 'rgba(26, 156, 74, 0.25)');
    square(chosen.lat, chosen.lon, '#e0302a');
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#fff';
    ctx.fillStyle = '#0d6b30';
    if (zoom >= 12)
      for (const p of places) {
        const [x, y] = project(p.lat, p.lon);
        const lines = addressLines(p.name);
        lines.forEach((text, i) => {
          const ly = y * k - top + (i - (lines.length - 1) / 2) * 17;
          ctx.strokeText(text, x * k - left, ly);
          ctx.fillText(text, x * k - left, ly);
        });
      }
    drawCourse(k, left, top);
  }

  /** While a time trial is on, the line at the top says which. */
  function tell() {
    if (active) status.textContent = `タイムトライアル: ${courseName(active)}（地図の丸印がスタートとゴール）`;
  }

  /** The start and the goal of the time trial being driven. */
  function drawCourse(k: number, left: number, top: number) {
    if (!active) return;
    const pins = ([['スタート', active.start, '#0a8f86'], ['ゴール', active.goal, '#d18b00']] as const).map(([text, p, color]) => {
      const at = lonLat(p), [x, y] = project(at.lat, at.lon);
      return { text: `${text}: ${pointName(p)}`, color, x: x * k - left, y: y * k - top };
    });
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const p of pins) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 9, 0, 6.3);
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      ctx.lineWidth = 5;
      ctx.strokeText(p.text, p.x, p.y - 20);
      ctx.fillText(p.text, p.x, p.y - 20);
    }
  }

  function setZoom(to: number, sx = canvas.clientWidth / 2, sy = canvas.clientHeight / 2) {
    const next = Math.max(5, Math.min(16, to));
    const dx = sx - canvas.clientWidth / 2, dy = sy - canvas.clientHeight / 2;
    // the point under the cursor stays there
    cx += dx / 2 ** zoom - dx / 2 ** next;
    cy += dy / 2 ** zoom - dy / 2 ** next;
    zoom = next;
    draw();
  }

  let press: { x: number; y: number; cx: number; cy: number; moved: boolean } | null = null;
  canvas.onpointerdown = (e) => {
    press = { x: e.clientX, y: e.clientY, cx, cy, moved: false };
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (!press) return;
    const dx = e.clientX - press.x, dy = e.clientY - press.y;
    if (Math.hypot(dx, dy) > 4) press.moved = true;
    if (!press.moved) return;
    cx = press.cx - dx / 2 ** zoom;
    cy = press.cy - dy / 2 ** zoom;
    draw();
  };
  canvas.onpointerup = (e) => {
    if (press && !press.moved && !busy) {
      const r = canvas.getBoundingClientRect(), k = 2 ** zoom;
      const [lat, lon] = unproject(cx + (e.clientX - r.x - r.width / 2) / k, cy + (e.clientY - r.y - r.height / 2) / k);
      // a click means the saved map it lands on, or else the square of the lattice it is in
      const inside = (p: Place) => Math.abs(lat - p.lat) * 110920 <= PLACE_SIZE / 2 && Math.abs(lon - p.lon) * 111320 * Math.cos((p.lat * Math.PI) / 180) <= PLACE_SIZE / 2;
      const spot = squareAt(lat, lon);
      const near = (p: Place) => Math.abs(p.lat - spot.lat) < 1e-4 && Math.abs(p.lon - spot.lon) < 1e-4;
      choose(places.find(near) ?? places.find(inside) ?? spot);
      draw();
    }
    press = null;
  };
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    setZoom(zoom - Math.sign(e.deltaY), e.clientX - r.x, e.clientY - r.y);
  });
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-zoom]')) b.onclick = () => setZoom(zoom + Number(b.dataset.zoom));

  const open = (p: Place) => (p.id === CELL_ID ? close() : go(p));
  function choose(at: { lat: number; lon: number }) {
    chosen = at;
    goButton.disabled = false;
    const map = saved(at);
    goButton.textContent = map ? 'このマップを開く' : 'この場所の地図をダウンロード';
    editButton.hidden = !canEdit || !map; // only a saved map has something to edit
    status.textContent = map
      ? `「${map.name}」を選んでいます。ほかの場所はクリックして選びます`
      : `選んだ場所: 北緯 ${at.lat.toFixed(5)} 東経 ${at.lon.toFixed(5)}${zoom < 12 ? '（拡大すると正確に選べます）' : ''}`;
  }

  goButton.onclick = async () => {
    if (busy) return;
    const map = saved(chosen);
    if (map) return open(map);
    busy = true;
    goButton.disabled = true;
    const started = Date.now(), id = placeId(chosen.lat, chosen.lon);
    console.log(`[地図ダウンロード] 開始 ${id}（途中経過は npm run dev の画面に出ます）`);
    try {
      const place = await downloadMap(id, (s) => (status.textContent = `ダウンロード中…少々お待ちください（数分かかることがあります・${s}秒経過）`));
      console.log(`[地図ダウンロード] 完了 ${place.name}（${Math.round((Date.now() - started) / 1000)}秒）`);
      if (root.isConnected) go(place);
    } catch (err) {
      console.error('[地図ダウンロード] 失敗', err);
      status.textContent = 'ダウンロードできませんでした: ' + (err instanceof Error ? err.message : String(err));
      goButton.disabled = false;
    } finally {
      busy = false;
    }
  };
  editButton.onclick = () => {
    const map = saved(chosen);
    if (!map) return;
    const u = new URL(cellUrl(map.id, map.name));
    u.pathname = u.pathname.replace(/[^/]*$/, 'editor.html');
    window.open(u, '_blank', 'noopener'); // a new tab: what is being played here stays
  };

  // the keys belong to this screen while it is up (the game and the editor listen on the window too)
  const keys = (e: KeyboardEvent) => {
    e.stopImmediatePropagation();
    if (e.key === 'Escape') close();
  };
  function close() {
    window.removeEventListener('keydown', keys, true);
    window.removeEventListener('resize', draw);
    root.remove();
  }
  window.addEventListener('keydown', keys, true);
  window.addEventListener('resize', draw);
  root.querySelector<HTMLButtonElement>('[data-close]')!.onclick = close;

  if (active && !from) {
    // bring the course into view if this map is too far from it to show both ends
    const ends = [active.start, active.goal].map((p) => {
      const at = lonLat(p);
      return project(at.lat, at.lon);
    });
    const k = 2 ** zoom, w = canvas.clientWidth / 2 - 80, h = canvas.clientHeight / 2 - 40;
    if (ends.some(([x, y]) => Math.abs(x - cx) * k > w || Math.abs(y - cy) * k > h)) [cx, cy] = [(ends[0][0] + ends[1][0]) / 2, (ends[0][1] + ends[1][1]) / 2];
  }

  choose(centre);
  tell();
  draw();
  savedMaps().then((found) => {
    const untouched = chosen === centre;
    places = found;
    // the saved map covering the starting square, if there is one
    if (untouched) choose(places.find((p) => p.id === placeId(centre.lat, centre.lon)) ?? centre);
    tell();
    draw();
  });
}
