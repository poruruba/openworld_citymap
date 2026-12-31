/** Changes to the roads: cut, join, detach, elevate, lanes. */
import { FOOTBRIDGE, isFootbridge } from '../world/decks';
import { laneWidth } from '../world/lanes';
import { $, ed, items, nodes, undoStack, round, clone, type Op, type Road } from './state';
import { cutPoint, detachAt, joinAt } from './roadQuery';
import { commit } from './history';
import { refresh, status } from './panel';
import { draw } from './draw';

/** Cut road `k` in two at the pointer: the first piece keeps its place, the second goes to the end of the list. */
export function cut(k: number, x: number, z: number) {
  const r = items.road[k] as Road, at = cutPoint(k, x, z);
  if (!at) return status('端に近すぎるので区切れません。');
  const node = nodes.length / 2;
  nodes.push(at.x, at.z);
  const join = (head: number[], tail: number[]) => {
    // a cut on an existing bend must not leave the point twice
    if (Math.hypot(head.at(-2)! - tail[0], head.at(-1)! - tail[1]) < 0.15) head = head.slice(0, -2);
    return [...head, ...tail];
  };
  const first = { ...r, b: node, pts: join(r.pts.slice(0, at.i + 2), [at.x, at.z]) };
  const rest = r.pts.slice(at.i + 2);
  const second = { ...r, a: node, pts: Math.hypot(rest[0] - at.x, rest[1] - at.z) < 0.15 ? rest : [at.x, at.z, ...rest] };
  const also: Op = { layer: 'road', index: items.road.length, before: null, after: second };
  commit('road', k, r, first, also);
  status('道を区切りました。');
  return node;
}

/** Build the drawn road, cutting the roads it meets; the whole thing is undone in one step. */
export function finishLink() {
  const points = ed.link;
  ed.link = [];
  if (points.length < 4) return draw();
  const from = undoStack.length;
  const first = joinAt(points[0], points[1])!;
  // a road that meets an expressway at either end is built as one, so that it ramps up to it instead of
  // pulling it down to the ground
  const last = joinAt(points.at(-2)!, points.at(-1)!), ends = [first, last].flatMap((h) => (h ? [items.road[h.k] as Road] : []));
  const like = ends.find((r) => r.raw[0] === 7) ?? ed.linkFrom ?? ends[0];
  const nodeAt = (x: number, z: number) => {
    const hit = joinAt(x, z);
    if (!hit) {
      nodes.push(round(x), round(z));
      return { node: nodes.length / 2 - 1, x: round(x), z: round(z) };
    }
    if (hit.node < 0) hit.node = cut(hit.k, x, z)!;
    return hit;
  };
  const start = nodeAt(points[0], points[1]), end = nodeAt(points.at(-2)!, points.at(-1)!);
  if (start.node !== end.node) {
    const pts = [start.x, start.z, ...points.slice(2, -2).map(round), end.x, end.z];
    // same kind and width as the road it starts from (or the expressway it meets), not designated as elevated
    commit('road', items.road.length, null, { ...clone(like), a: start.node, b: end.node, up: 0, pts });
    status('道を繋ぎました。');
  }
  // several changes, one step to undo
  const ops = undoStack.splice(from);
  for (let i = ops.length - 2; i >= 0; i--) {
    let tail = ops[i];
    while (tail.also) tail = tail.also;
    tail.also = ops[i + 1];
  }
  if (ops.length) undoStack.push(ops[0]);
  refresh();
}

/** Give the roads found by detachAt a junction of their own, in the same place: they no longer meet the others. */
export function detach(x: number, z: number) {
  const hit = detachAt(x, z);
  if (!hit) return status('ここには、ほかの道との接続がありません。');
  const node = nodes.length / 2;
  nodes.push(nodes[hit.node * 2], nodes[hit.node * 2 + 1]);
  let op: Op | undefined;
  for (const i of hit.roads) {
    const r = items.road[i] as Road;
    op = { layer: 'road', index: i, before: r, after: { ...r, a: r.a === hit.node ? node : r.a, b: r.b === hit.node ? node : r.b }, also: op };
  }
  commit(op!.layer, op!.index, op!.before, op!.after, op!.also); // one step to undo
  status('接続を外しました。');
}

/** Elevate road `index` (up = 1) or put it back on the ground (0). */
export function paint(index: number, up: number) {
  const r = items.road[index] as Road;
  if (!!r.up !== !!up) commit('road', index, r, { ...r, up });
}

// what a road can be turned into: class, width x 10, car, ai, as tools/fetch_map.py writes them
const ROAD_KINDS: Record<string, [number, number, number, number]> = {
  footbridge: [6, 24, 0, 0],
  footway: [6, 18, 0, 0],
  pedestrian: [5, 50, 0, 0],
  service: [4, 30, 1, 0],
  residential: [3, 45, 1, 0],
};

/** Turn road `index` into the chosen kind. Expressways are left as they are: their ramps and heights go with them. */
export function setKind(index: number) {
  const r = items.road[index] as Road;
  const kind = $<HTMLSelectElement>('roadkind').value;
  const [k, width, car, ai] = ROAD_KINDS[kind];
  const raw = [k, width, car, ai, car ? r.raw[4] : 0];
  // a footbridge is a path marked so in `up`; what stops being one comes down
  const up = kind === 'footbridge' ? FOOTBRIDGE : isFootbridge({ car: r.car, bridge: r.up }) ? 0 : r.up;
  if (r.raw[0] === 7 || (!r.lanes && up === r.up && raw.every((v, i) => v === r.raw[i]))) return;
  commit('road', index, r, { ...r, raw, car: !!car, w: width / 10, lanes: 0, up });
}

/** Give road `index` the chosen number of lanes (0 = back to the width it was imported with). */
export function setLanes(index: number) {
  const r = items.road[index] as Road, lanes = Number($<HTMLSelectElement>('lanes').value);
  if (r.lanes !== lanes) commit('road', index, r, { ...r, lanes, w: lanes ? laneWidth(lanes, !!r.raw[4]) : r.raw[1] / 10 });
}
