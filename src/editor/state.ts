/**
 * What the parts of the map editor share: the items being edited, how they are looked at, and what is picked.
 *
 * Coordinates here are metres (x = east, z = south). map.json stores them times ten, so values are
 * converted on load and on save; stores.json is already in metres.
 */
import type { Landmark } from '../world/landmarks';
import type { Placed } from '../world/Models';

export type Layer = 'building' | 'green' | 'water' | 'bare' | 'store' | 'road' | 'model' | 'landmark';
export type Mode = 'pan' | 'select' | 'cut' | 'erase' | 'join' | 'detach' | 'lanes' | 'type' | Layer;
export interface Poly { pts: number[]; h?: number } // x,z pairs; h only on buildings
export interface Store { x: number; z: number; kind: string; name: string; face?: number }
/**
 * A road segment between two nodes. It can be cut in two and made elevated (up = OSM layer, 0 on the ground);
 * `raw` is the rest of its map.json entry, carried through unchanged.
 */
export interface Road { a: number; b: number; raw: number[]; w: number; lanes: number; car: boolean; up: number; pts: number[] }
export type Item = Poly | Store | Road | Placed | Landmark;
export interface Picked { layer: Layer; index: number }
/** One undoable change: the item at `index` went from `before` to `after` (null = did not exist). */
export interface Op extends Picked { before: Item | null; after: Item | null; also?: Op }

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
export const canvas = $<HTMLCanvasElement>('view');
export const ctx = canvas.getContext('2d')!;

export const items: Record<Layer, Item[]> = { building: [], green: [], water: [], bare: [], store: [], road: [], model: [], landmark: [] };
export const show = { photo: true, roads: true, buildings: true, green: true, water: true, bare: true, stores: true };
export const view = { x: 0, z: 0, scale: 1 }; // world point at the centre of the canvas, and pixels per metre
export const mouse = { x: 0, z: 0 };
export const photo = new Image(); // the aerial photo under the map
export const shapes = new Map<string, [number, number]>(); // model file -> width and depth in its own units
export const nodes: number[] = []; // road junctions, x,z pairs as in map.json but in metres; cuts add to the end
export const undoStack: Op[] = [];
export const redoStack: Op[] = [];

/** The single values that more than one part changes. */
export const ed = {
  half: { x: 700, z: 700 }, // half the size of the map
  mode: 'pan' as Mode,
  selected: null as Picked | null,
  draft: [] as number[], // polygon being drawn
  link: [] as number[], // new road being drawn: it starts on a road, and ends on one unless Enter is pressed
  // the road clicked to start it: at a junction the point alone does not tell which of the roads there was meant
  linkFrom: null as Road | null,
  spaceHeld: false, // pans for as long as it is down, in any mode
  loaded: false,
  savedAt: null as Op | null, // top of the undo stack at the last save
  mapNodes: 0, // how many of the nodes came from the file
  // what the next thing put down will get: the last value typed or chosen
  newHeight: 8,
  newKind: '',
  newFace: '', // '' = let the game choose from the roads
  newRot: 0,
  newWidth: 14,
  placing: '', // the model that a click on the map puts down
};
export const dirty = () => (undoStack.at(-1) ?? null) !== ed.savedAt;

export const toScreen = (x: number, z: number): [number, number] => [(x - view.x) * view.scale + canvas.clientWidth / 2, (z - view.z) * view.scale + canvas.clientHeight / 2];
export const toWorld = (sx: number, sy: number): [number, number] => [(sx - canvas.clientWidth / 2) / view.scale + view.x, (sy - canvas.clientHeight / 2) / view.scale + view.z];
export const round = (v: number) => Math.round(v * 10) / 10;
export const clone = <T>(v: T): T => structuredClone(v);
/** Degrees as a whole number from 0 to 359. */
export const bearing = (deg: number) => ((Math.round(deg) % 360) + 360) % 360;
