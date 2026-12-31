/**
 * At the edge of a map: ask whether to go on to the next one, downloading it first if it is not there yet.
 */
import { downloadMap, savedMaps, waitingText } from '../world/saved';
import { CELL_ID, DEFAULT, PLACE_SIZE, cellUrl, placeId, squareAt, type Place } from '../world/cells';

export interface AtEdge {
  /** Where the player is, in this map's metres (x = east, z = south). */
  x: number;
  z: number;
  /** Which edge: -1, 0 or 1 each way. */
  dx: number;
  dz: number;
  heading: number;
  mode: 'foot' | 'car' | 'air';
  kind: string; // of the car, if in one
  time: number; // hours
  weather: string;
  /** On a road: how high above the ground it is there (a deck, a tunnel), to arrive on the matching one. */
  road?: number;
  /** How damaged the car being driven is, per cent. */
  damage?: number;
  /** And the player, per cent. */
  hurt: number;
}

const M_LAT = 110920;
const mLon = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180);
const BEYOND = 40; // metres past the edge that a saved map has to cover to count as the next one

const CSS = `
.edge { position: fixed; inset: 0; z-index: 90; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,0.45); color: #fff; font-family: 'Yu Gothic UI', Meiryo, sans-serif; }
.edge > div { width: min(460px, 92vw); padding: 22px 26px; border-radius: 14px; background: rgba(14,16,28,0.94); border: 1px solid rgba(255,255,255,0.15); text-align: center; }
.edge p { margin: 0 0 16px; font-size: 16px; line-height: 1.7; }
.edge button { font: inherit; font-weight: 700; color: #fff; margin: 0 6px; padding: 10px 22px; border: 0; border-radius: 10px; cursor: pointer; background: rgba(255,255,255,0.14); }
.edge button.yes { background: linear-gradient(90deg, #ff4fa0, #ff7a59); }
.edge button:disabled { opacity: 0.45; cursor: default; }
`;

/** The saved map covering the ground just past this edge, or else where the next one would be. */
async function nextMap(at: AtEdge) {
  const list = await savedMaps();
  const here = list.find((p) => p.id === CELL_ID) ?? (CELL_ID === DEFAULT.id ? DEFAULT : null);
  if (!here) return null;
  const lat = here.lat - (at.z + at.dz * BEYOND) / M_LAT, lon = here.lon + (at.x + at.dx * BEYOND) / mLon(here.lat);
  const away = (p: Place) => Math.max(Math.abs(p.lat - lat) * M_LAT, Math.abs(p.lon - lon) * mLon(p.lat));
  const found = list.filter((p) => p.id !== CELL_ID && away(p) <= PLACE_SIZE / 2).sort((a, b) => away(a) - away(b))[0];
  // the square beside this one, edge to edge
  const nextLat = here.lat - (at.dz * PLACE_SIZE) / M_LAT, nextLon = here.lon + (at.dx * PLACE_SIZE) / mLon(here.lat);
  const square = squareAt(nextLat, nextLon); // the same square the whole-Japan picker would call it
  // where the player actually is, to arrive at
  const stand = { lat: here.lat - at.z / M_LAT, lon: here.lon + at.x / mLon(here.lat) };
  return { found, id: placeId(square.lat, square.lon), ...stand };
}

/** Where to arrive: the same spot on the ground, in the other map's metres. */
function arrival(at: AtEdge, map: Place, lat: number, lon: number) {
  const u = new URL(cellUrl(map.id, map.name));
  const x = (lon - map.lon) * mLon(map.lat), z = -(lat - map.lat) * M_LAT;
  u.searchParams.set('enter', [x.toFixed(1), z.toFixed(1), at.heading.toFixed(3), at.mode, at.kind, at.time.toFixed(3), at.weather, at.road?.toFixed(1) ?? '', at.damage?.toFixed(1) ?? '', at.hurt.toFixed(1)].join(','));
  return u.toString();
}

/** Puts the question up; `stay` is called if the player is not going anywhere (an aircraft then turns round). */
export async function askNextMap(at: AtEdge, stay: () => void) {
  const next = await nextMap(at);
  if (!next) return stay();
  const side = (at.dz < 0 ? '北' : at.dz > 0 ? '南' : '') + (at.dx > 0 ? '東' : at.dx < 0 ? '西' : '');
  const root = document.createElement('div');
  root.className = 'edge';
  root.innerHTML = `<style>${CSS}</style><div><p></p><button class="yes"></button><button class="no">このマップに残る</button></div>`;
  const text = root.querySelector('p')!, yes = root.querySelector<HTMLButtonElement>('.yes')!;
  text.textContent = next.found
    ? `${side}の端に着きました。「${next.found.name}」のマップに切り替えますか？`
    : `${side}の端に着きました。この先の地図はまだありません。ダウンロードしますか？`;
  yes.textContent = next.found ? '切り替える' : 'ダウンロードする';
  document.body.append(root);

  let open = true, busy = false;
  const close = () => {
    open = false;
    window.removeEventListener('keydown', keys, true);
    root.remove();
    stay();
  };
  const go = async () => {
    if (busy) return;
    busy = true;
    yes.disabled = true;
    try {
      const map = next.found ?? (await downloadMap(next.id, (s) => (text.textContent = waitingText(s))));
      if (open) location.href = arrival(at, map, next.lat, next.lon); // not if the player gave up waiting
    } catch (err) {
      text.textContent = 'ダウンロードできませんでした: ' + (err instanceof Error ? err.message : String(err));
    }
  };
  // Enter / Esc, or A / B on a controller; the keys belong to this question while it is up
  const keys = (e: KeyboardEvent) => {
    e.stopImmediatePropagation();
    e.preventDefault();
    if (e.repeat) return;
    if (e.code === 'Enter' || e.code === 'NumpadEnter') go();
    else if (e.code === 'Escape') close();
  };
  window.addEventListener('keydown', keys, true);
  yes.onclick = go;
  root.querySelector<HTMLButtonElement>('.no')!.onclick = close;
  let was = [true, true]; // a button already held (the brake, say) does not answer
  const poll = () => {
    if (!open) return;
    const pads = Array.from(navigator.getGamepads?.() ?? []);
    const held = [0, 1].map((i) => pads.some((p) => p?.buttons[i]?.pressed));
    if (held[0] && !was[0]) go();
    if (held[1] && !was[1]) return close();
    was = held;
    requestAnimationFrame(poll);
  };
  poll();
}
