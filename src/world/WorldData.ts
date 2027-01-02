import { cellDir } from './cells';
import type { Deck } from './decks';
import type { RawTunnel } from './tunnels';
import { parseMap } from './mapData';
import type { Landmark } from './landmarks';

export { terrainHeight } from './mapData';

/** Baked real-world map data (see tools/fetch_map.py): OpenStreetMap geometry + GSI elevation and aerial photo. */
export interface Edge {
  id: number;
  a: number; // node index at pts[0]
  b: number; // node index at the last point
  k: number; // class: 0 arterial, 1 secondary, 2 tertiary, 3 residential, 4 service, 5 pedestrian street, 6 footpath
  w: number; // width (m)
  car: boolean; // drivable
  ai: boolean; // used by ambient traffic
  oneway: boolean; // a -> b only
  lanes: number; // lanes each way set in the editor, 0 = as imported
  motorway: boolean; // expressway (class 7 in map.json): no walkers, no parking
  bridge: number; // OSM layer of an elevated road, 0 on the ground
  deck?: Deck; // its heights (see decks.ts)
  elevated?: boolean; // a path marked elevated in the editor, as against one only climbing to what it joins
  tunnel?: boolean; // under ground (see tunnels.ts)
  pts: Float32Array; // x,z pairs
  len: number;
}
/** Chain id as baked by tools/fetch_stores.py ('famima', 'yoshinoya', 'mufg', ...); Stores.ts holds the look of each. */
export type StoreKind = string;
export interface WorldData {
  hx: number;
  hz: number;
  cell: number;
  nx: number;
  nz: number;
  dem: Uint16Array; // centimetres above the lowest point
  farScale: number;
  landmarks?: Landmark[] | null; // as set in the editor
  /** Toll gates, [x, z, name, 1 for an ETC gantry] (see tools/fetch_tolls.py). */
  tolls?: [number, number, string, number][];
  /** Filling stations, [x, z, name, brand, outline of the lot] (see tools/fetch_fuel.py). */
  fuel?: [number, number, string, string, number[]][];
  /** Where the expressway ways lead, and the names of their junctions (see tools/fetch_forks.py). */
  forks?: { ways: [string, string, number[]][]; junctions: [number, number, string][] } | null;
  tunnels?: RawTunnel[]; // as in tunnels.json, added to the roads when the city is built
  origin: [number, number]; // latitude and longitude of the middle of the map
  nodes: Float32Array;
  edges: Edge[];
  adj: number[][]; // edge ids touching each node
  buildings: { h: number; pts: Float32Array }[];
  green: Float32Array[];
  water: Float32Array[];
  bare: Float32Array[];
  trees: Float32Array;
  /** Pieces of railway track as mapped (no tunnels). */
  rails: Float32Array[];
  /** Chain stores at their mapped positions (see tools/fetch_stores.py). */
  /** face: compass degrees the frontage should look (0 = north, 90 = east), set in the editor; otherwise chosen from the roads. */
  stores: { kind: StoreKind; x: number; z: number; name: string; face?: number }[];
  ground: HTMLImageElement;
  far: HTMLImageElement;
}

const url = (name: string) => new URL(cellDir() + name, document.baseURI).href;
function image(name: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('failed to load ' + name));
    img.src = url(name);
  });
}

/** Whether the buildings of the map now loaded are from PLATEAU, which then has to be credited. */
export let usesPlateau = false;

export async function loadWorld(): Promise<WorldData> {
  // optional: a map baked without it simply has no chain stores
  const storesRaw: any[] = await fetch(url('stores.json')).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const landmarks = await fetch(url('landmarks.json')).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const tolls = await fetch(url('tolls.json')).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const forks = await fetch(url('forks.json')).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const fuel = await fetch(url('fuel.json')).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const tunnels = await fetch(url('tunnels.json')).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const [raw, demBuf, ground, far] = await Promise.all([
    fetch(url('map.json')).then((r) => r.json()),
    fetch(url('dem.bin')).then((r) => r.arrayBuffer()),
    image('ground.jpg'),
    image('far.jpg'),
  ]);
  usesPlateau = !!raw.plateau;
  return {
    ...parseMap(raw, demBuf),
    stores: storesRaw.map((s) => ({ kind: s[0], x: s[1], z: s[2], name: s[3], face: s[4] })),
    ground, far, landmarks, tolls, forks, fuel, tunnels,
  };
}
