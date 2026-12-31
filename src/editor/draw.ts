/** The map as seen from above, on the editor's canvas: one function for each layer, called in order by draw(). */
import type { Landmark } from '../world/landmarks';
import type { Placed } from '../world/Models';
import { canvas, ctx, ed, items, nodes, show, view, mouse, photo, toScreen, type Picked, type Poly, type Road, type Store } from './state';
import { KINDS, kindName, outline, modelHandle, spanOf, handleOf } from './kinds';
import { roadAt, cutPoint, joinAt, detachAt } from './roadQuery';

function trace(p: number[], close: boolean) {
  ctx.beginPath();
  for (let i = 0; i < p.length; i += 2) {
    const [x, y] = toScreen(p[i], p[i + 1]);
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  if (close) ctx.closePath();
}
/** A cross over the middle of the view: where the photo looks. Dark under light, so it shows on any ground. */
function drawCentre(x: number, y: number) {
  for (const [colour, width] of [['rgba(0, 0, 0, 0.75)', 4], ['#ffd23c', 2]] as const) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      ctx.moveTo(x + dx * 7, y + dy * 7);
      ctx.lineTo(x + dx * 15, y + dy * 15);
    }
    ctx.stroke();
  }
}

export function draw() {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  drawPhoto();
  drawAreas();
  if (show.roads) drawRoads();
  if (show.buildings) drawBuildings();
  if (show.stores) drawStores();
  drawModels();
  if (ed.selected) drawSelection(ed.selected);
  if (ed.draft.length) drawDraft();
  drawLandmarks();
  drawCentre(w / 2, h / 2);
}

/** The aerial photo, and the edge of the map. */
function drawPhoto() {
  const half = ed.half;
  const [left, top] = toScreen(-half.x, -half.z);
  if (show.photo && photo.complete && photo.naturalWidth) ctx.drawImage(photo, left, top, half.x * 2 * view.scale, half.z * 2 * view.scale);
  ctx.strokeStyle = '#8fa0c0';
  ctx.lineWidth = 1;
  ctx.strokeRect(left, top, half.x * 2 * view.scale, half.z * 2 * view.scale);
}

/** Water, bare ground and green areas. */
function drawAreas() {
  if (show.water) {
    ctx.fillStyle = 'rgba(40, 130, 255, 0.35)';
    ctx.strokeStyle = '#4aa3ff';
    for (const g of items.water as Poly[]) { trace(g.pts, true); ctx.fill('evenodd'); ctx.stroke(); } // even-odd as in the game: islands stay land
  }
  if (show.bare) {
    ctx.fillStyle = 'rgba(165, 115, 60, 0.6)';
    ctx.strokeStyle = '#d9a066';
    for (const g of items.bare as Poly[]) { trace(g.pts, true); ctx.fill(); ctx.stroke(); }
  }
  if (show.green) {
    ctx.fillStyle = 'rgba(70, 200, 90, 0.3)';
    ctx.strokeStyle = '#57d46e';
    for (const g of items.green as Poly[]) { trace(g.pts, true); ctx.fill(); ctx.stroke(); }
  }
}

function drawRoads() {
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const r of items.road as Road[]) {
    ctx.strokeStyle = !r.car && r.up === 2 ? 'rgba(60, 200, 230, 0.95)' /* footbridge */ : r.up && ed.mode === 'road' ?'rgba(255, 130, 0, 0.95)' :ed.mode === 'lanes' && r.lanes ? ['', 'rgba(80, 220, 120, 0.9)', 'rgba(60, 170, 255, 0.9)', 'rgba(220, 90, 255, 0.9)'][r.lanes] : r.car ? 'rgba(255, 255, 255, 0.45)' : 'rgba(255, 220, 150, 0.45)'; // orange: elevated
    ctx.lineWidth = Math.max(1, r.w * view.scale * 0.8);
    trace(r.pts, false);
    ctx.stroke();
  }
  // which roads are one-way, and which way: a street drawn as two of these has a line for each direction
  if (ed.mode === 'lanes' || ed.mode === 'join') drawOneWays();
  // the joints, so it shows where one piece ends and the next begins
  if (ed.mode === 'road' || ed.mode === 'cut' || ed.mode === 'erase' || ed.mode === 'join' || ed.mode === 'detach' || ed.mode === 'type') {
    ctx.fillStyle = '#20c8ff';
    for (const r of items.road as Road[])
      for (const i of [0, r.pts.length - 2]) {
        const [x, y] = toScreen(r.pts[i], r.pts[i + 1]);
        ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
      }
    drawRoadHint();
  }
}

function drawOneWays() {
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 2;
  for (const r of items.road as Road[]) {
    if (!r.car || !r.raw[4]) continue;
    let run = 0, next = 0;
    for (let i = 0; i + 2 < r.pts.length; i += 2) {
      const [ax, ay] = toScreen(r.pts[i], r.pts[i + 1]), [bx, by] = toScreen(r.pts[i + 2], r.pts[i + 3]);
      const len = Math.hypot(bx - ax, by - ay), dx = (bx - ax) / (len || 1), dy = (by - ay) / (len || 1);
      if (!next) next = 20;
      for (; next < run + len; next += 70) {
        const x = ax + dx * (next - run), y = ay + dy * (next - run);
        ctx.beginPath();
        ctx.moveTo(x - dx * 5 - dy * 4, y - dy * 5 + dx * 4);
        ctx.lineTo(x, y);
        ctx.lineTo(x - dx * 5 + dy * 4, y - dy * 5 - dx * 4);
        ctx.stroke();
      }
      run += len;
    }
  }
}

/** What a click would do, in the road modes. */
function drawRoadHint() {
  if (ed.mode === 'join') {
    if (ed.link.length) {
      ctx.strokeStyle = '#ffd23c';
      ctx.lineWidth = 3;
      trace([...ed.link, mouse.x, mouse.z], false);
      ctx.stroke();
    }
    const hit = joinAt(mouse.x, mouse.z);
    if (hit) {
      const [x, y] = toScreen(hit.x, hit.z);
      ctx.strokeStyle = '#ffd23c';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 8, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  if (ed.mode === 'detach') {
    const hit = detachAt(mouse.x, mouse.z);
    if (hit) {
      ctx.strokeStyle = 'rgba(255, 210, 60, 0.95)'; // what a click would separate from the rest
      for (const k of hit.roads) {
        const r = items.road[k] as Road;
        ctx.lineWidth = Math.max(3, r.w * view.scale * 0.8);
        trace(r.pts, false);
        ctx.stroke();
      }
      const [x, y] = toScreen(nodes[hit.node * 2], nodes[hit.node * 2 + 1]);
      ctx.strokeStyle = 'rgba(255, 40, 40, 0.95)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  if (ed.mode === 'erase') {
    const k = roadAt(mouse.x, mouse.z);
    if (k >= 0) {
      const r = items.road[k] as Road;
      ctx.strokeStyle = 'rgba(255, 40, 40, 0.9)'; // what a click would remove
      ctx.lineWidth = Math.max(3, r.w * view.scale * 0.8);
      trace(r.pts, false);
      ctx.stroke();
    }
  }
  if (ed.mode === 'cut') {
    const k = roadAt(mouse.x, mouse.z), at = k < 0 ? null : cutPoint(k, mouse.x, mouse.z);
    if (at) {
      const [x, y] = toScreen(at.x, at.z);
      ctx.strokeStyle = '#ffd23c';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

function drawBuildings() {
  ctx.lineWidth = 1;
  ctx.fillStyle = 'rgba(170, 80, 255, 0.35)';
  ctx.strokeStyle = '#c99bff';
  for (const b of items.building as Poly[]) { trace(b.pts, true); ctx.fill(); ctx.stroke(); }
}

function drawStores() {
  ctx.font = '12px "Yu Gothic UI", Meiryo, sans-serif';
  for (const s of items.store as Store[]) {
    const [x, y] = toScreen(s.x, s.z);
    if (s.face !== undefined) {
      const a = (s.face * Math.PI) / 180, ux = Math.sin(a), uy = -Math.cos(a);
      ctx.strokeStyle = '#ff5aa5';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + ux * 18, y + uy * 18);
      ctx.moveTo(x + ux * 11 - uy * 5, y + uy * 11 + ux * 5);
      ctx.lineTo(x + ux * 18, y + uy * 18);
      ctx.lineTo(x + ux * 11 + uy * 5, y + uy * 11 - ux * 5);
      ctx.stroke();
    }
    ctx.fillStyle = '#ff5aa5';
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000';
    // past the arrow when it points at the name
    const tx = x + (s.face !== undefined && Math.sin((s.face * Math.PI) / 180) > 0.5 ? 23 : 9);
    ctx.strokeText(kindName(s.kind), tx, y + 4);
    ctx.fillStyle = '#fff';
    ctx.fillText(kindName(s.kind), tx, y + 4);
  }
}

/** Models: the ground they cover, and an arrow out of their front. */
function drawModels() {
  ctx.font = '12px "Yu Gothic UI", Meiryo, sans-serif';
  items.model.forEach((item, i) => {
    const m = item as Placed, p = outline(m), on = ed.selected?.layer === 'model' && ed.selected.index === i;
    trace(p, true);
    ctx.fillStyle = 'rgba(255, 90, 60, 0.35)';
    ctx.fill();
    ctx.lineWidth = on ? 3 : 1.5;
    ctx.strokeStyle = on ? '#ffd23c' : '#ff7a5c';
    ctx.stroke();
    const [cx, cy] = toScreen(m.x, m.z), [fx, fy] = toScreen((p[4] + p[6]) / 2, (p[5] + p[7]) / 2);
    const dx = fx - cx, dy = fy - cy, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(fx + ux * 12, fy + uy * 12);
    ctx.moveTo(fx + ux * 4 - uy * 6, fy + uy * 4 + ux * 6);
    ctx.lineTo(fx + ux * 12, fy + uy * 12);
    ctx.lineTo(fx + ux * 4 + uy * 6, fy + uy * 4 - ux * 6);
    ctx.stroke();
    if (on) {
      const [hx, hy] = toScreen(...modelHandle(m));
      ctx.fillStyle = '#ffd23c';
      ctx.beginPath();
      ctx.arc(hx, hy, 7, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000';
    ctx.strokeText(m.file, cx + 9, cy - 6);
    ctx.fillStyle = '#fff';
    ctx.fillText(m.file, cx + 9, cy - 6);
  });
}

/** The ring round a picked store, or the corners of a picked outline. Models and landmarks show it in their own drawing. */
function drawSelection(picked: Picked) {
  if (picked.layer !== 'store' && !KINDS[picked.layer].polygon) return;
  const it = items[picked.layer][picked.index];
  ctx.strokeStyle = '#ffd23c';
  ctx.lineWidth = 2.5;
  if (picked.layer === 'store') {
    const [x, y] = toScreen((it as Store).x, (it as Store).z);
    ctx.beginPath();
    ctx.arc(x, y, 10, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const p = (it as Poly).pts;
    trace(p, true);
    ctx.stroke();
    ctx.fillStyle = '#ffd23c';
    for (let i = 0; i < p.length; i += 2) {
      const [x, y] = toScreen(p[i], p[i + 1]);
      ctx.fillRect(x - 4, y - 4, 8, 8);
    }
  }
}

/** The outline being drawn, out to the pointer. */
function drawDraft() {
  ctx.strokeStyle = '#ffd23c';
  ctx.lineWidth = 2;
  trace([...ed.draft, mouse.x, mouse.z], false);
  ctx.stroke();
  const [x, y] = toScreen(ed.draft[0], ed.draft[1]);
  ctx.beginPath();
  ctx.arc(x, y, 6, 0, Math.PI * 2);
  ctx.stroke();
}

/** Landmarks from above: a bar across its width, and an arrow the way it faces; the picked one gets a handle. */
function drawLandmarks() {
  items.landmark.forEach((item, i) => {
    const l = item as Landmark, turn = (l.dir * Math.PI) / 180, fx = Math.sin(turn), fz = -Math.cos(turn), h = spanOf(l) / 2;
    const on = ed.selected?.layer === 'landmark' && ed.selected.index === i;
    ctx.strokeStyle = on ? '#ffd23c' : '#ff7ac8';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(3, 5 * view.scale);
    trace([l.x + fz * h, l.z - fx * h, l.x - fz * h, l.z + fx * h], false);
    ctx.stroke();
    ctx.lineWidth = 2;
    const tip = handleOf(l);
    trace([l.x, l.z, tip[0], tip[1]], false);
    ctx.stroke();
    if (on) {
      const [x, y] = toScreen(tip[0], tip[1]);
      ctx.fillStyle = '#ffd23c';
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();
    } else {
      trace([tip[0] - fx * 9 + fz * 6, tip[1] - fz * 9 - fx * 6, tip[0], tip[1], tip[0] - fx * 9 - fz * 6, tip[1] - fz * 9 + fx * 6], false);
      ctx.stroke();
    }
  });
}
