import { deckY } from './decks';
import { WorldData, Edge, terrainHeight } from './WorldData';
import { segmentT } from '../segment';

export interface RoadHit {
  edge: Edge;
  seg: number; // index of the segment's first point
  x: number;
  z: number;
  dx: number; // unit direction of the segment (a -> b)
  dz: number;
  dist: number;
}

function cellKey(x: number, z: number) {
  return (Math.floor(x / 40) + 512) * 1024 + (Math.floor(z / 40) + 512);
}

/** The roads of a map, looked up by place: what is under a point, and which road is nearest. */
export class RoadIndex {
  private segHash = new Map<number, number[]>(); // (edge << 12 | segment) per 40 m cell

  constructor(private data: WorldData) {
    for (const e of data.edges) {
      const p = e.pts;
      // spatial hash of segments for nearest-road queries
      for (let i = 0; i < p.length - 2; i += 2) {
        const steps = Math.max(1, Math.ceil(Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]) / 30));
        for (let s = 0; s <= steps; s++) {
          const k = cellKey(p[i] + ((p[i + 2] - p[i]) * s) / steps, p[i + 1] + ((p[i + 3] - p[i + 1]) * s) / steps);
          let list = this.segHash.get(k);
          if (!list) this.segHash.set(k, (list = []));
          const code = e.id * 4096 + i / 2;
          if (list[list.length - 1] !== code) list.push(code);
        }
      }
    }
  }

  /** Whether a path `half` wide, at height `y` here, would show on a road for cars. */
  onCarRoad(x: number, z: number, y: number, half: number) {
    return this.covers(x, z, y, -1, true, half * 0.6, 2);
  }

  /** Whether some road other than `skip` has its surface at (x, z) close to height `y`. */
  covers(x: number, z: number, y: number, skip: number, carOnly = false, extra = 0, near = 1.5, beside = false) {
    const cx = Math.floor(x / 40), cz = Math.floor(z / 40);
    for (let i = cx - 1; i <= cx + 1; i++)
      for (let j = cz - 1; j <= cz + 1; j++)
        for (const code of this.segHash.get((i + 512) * 1024 + (j + 512)) ?? []) {
          const id = Math.floor(code / 4096), e = this.data.edges[id], s = (code % 4096) * 2, p = e.pts;
          if (id === skip || (carOnly && !e.car)) continue;
          const ex = p[s + 2] - p[s], ez = p[s + 3] - p[s + 1], len2 = ex * ex + ez * ez || 1;
          const t = segmentT(x, z, p[s], p[s + 1], ex, ez);
          // `beside`: only what lies along the road counts, not what is past its end (where the road just goes on)
          if (beside && ((s === 0 && t <= 0.001) || (s === p.length - 4 && t >= 0.999))) continue;
          if (Math.hypot(x - p[s] - ex * t, z - p[s + 1] - ez * t) > e.w / 2 + extra) continue;
          let h = terrainHeight(this.data, x, z);
          if (e.deck) {
            let along = Math.sqrt(len2) * t;
            for (let k = 0; k < s; k += 2) along += Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
            h = deckY(e.deck, along);
          }
          if (Math.abs(h - y) < near) return true;
        }
    return false;
  }

  /**
   * Height of what a wheel rolls on: the drawn road surface where there is one, else the terrain.
   * Road ribbons lie a little above the terrain and span it flat from kerb to kerb, so the terrain alone would sink the tyres.
   */
  height(x: number, z: number, from = -Infinity) {
    const ground = terrainHeight(this.data, x, z);
    let top = ground;
    // a deck counts only when it can be stepped onto: from the height `from`, or from the ground at its ramps
    const reach = Math.max(from, ground) + 1.2;
    let deck = -Infinity, off = Infinity; // the deck stood on, and how far from its centre line
    let bore = -Infinity, aside = Infinity; // and the same for the road of a tunnel one is in
    const cx = Math.floor(x / 40), cz = Math.floor(z / 40);
    for (let i = cx - 1; i <= cx + 1; i++)
      for (let j = cz - 1; j <= cz + 1; j++) {
        const list = this.segHash.get((i + 512) * 1024 + (j + 512));
        if (!list) continue;
        for (const code of list) {
          const e = this.data.edges[Math.floor(code / 4096)], s = (code % 4096) * 2, p = e.pts, half = e.w / 2;
          const ex = p[s + 2] - p[s], ez = p[s + 3] - p[s + 1], len2 = ex * ex + ez * ez || 1;
          const t = segmentT(x, z, p[s], p[s + 1], ex, ez);
          const qx = p[s] + ex * t, qz = p[s + 1] + ez * t, ox = x - qx, oz = z - qz;
          // a tunnel's road counts only for what is already down at its height, a little past the kerbs too
          const wide = e.tunnel ? half + 1 : half;
          if (ox * ox + oz * oz > wide * wide) continue;
          if (e.deck) {
            let along = Math.sqrt(len2) * t;
            for (let k = 0; k < s; k += 2) along += Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
            const h = deckY(e.deck, along) + 0.07 + (6 - e.k) * 0.012;
            // where pieces of one road meet on a slope each reaches a little past its end: the nearest one counts,
            // and only a clearly higher one (another level) overrules it
            const d = ox * ox + oz * oz;
            if (e.tunnel) {
              if (Math.abs(h - from) < 3 && d < aside) {
                bore = h;
                aside = d;
              }
              continue;
            }
            if (h <= reach && (h > deck + 2.5 || (h > deck - 2.5 && d < off))) {
              deck = h;
              off = d;
            }
            continue;
          }
          // same construction as the ribbon mesh: both kerbs at terrain height plus the class's lift, straight across
          const len = Math.sqrt(len2), dx = ex / len, dz = ez / len;
          const hl = terrainHeight(this.data, qx + dz * half, qz - dx * half), hr = terrainHeight(this.data, qx - dz * half, qz + dx * half);
          const f = ((ox * dz - oz * dx) / half + 1) / 2;
          top = Math.max(top, hr + (hl - hr) * f + 0.07 + (6 - e.k) * 0.012);
        }
      }
    // under ground the hill above does not count
    return bore > -Infinity ? bore : Math.max(top, deck);
  }

  /** Closest point on a road that passes `accept`, searching up to `maxDist` metres. */
  nearest(x: number, z: number, accept: (e: Edge) => boolean, maxDist = 400): RoadHit | null {
    let best: RoadHit | null = null, bd = maxDist;
    const reach = Math.ceil(maxDist / 40), cx = Math.floor(x / 40), cz = Math.floor(z / 40);
    for (let ring = 0; ring <= reach; ring++) {
      if (best && bd < (ring - 1) * 40) break;
      for (let i = cx - ring; i <= cx + ring; i++)
        for (let j = cz - ring; j <= cz + ring; j++) {
          if (Math.max(Math.abs(i - cx), Math.abs(j - cz)) !== ring) continue;
          const list = this.segHash.get((i + 512) * 1024 + (j + 512));
          if (!list) continue;
          for (const code of list) {
            const e = this.data.edges[Math.floor(code / 4096)], s = (code % 4096) * 2, p = e.pts;
            if (!accept(e)) continue;
            const ex = p[s + 2] - p[s], ez = p[s + 3] - p[s + 1], len2 = ex * ex + ez * ez || 1;
            const t = segmentT(x, z, p[s], p[s + 1], ex, ez);
            const qx = p[s] + ex * t, qz = p[s + 1] + ez * t, d = Math.hypot(x - qx, z - qz);
            if (d < bd) {
              const len = Math.sqrt(len2);
              bd = d;
              best = { edge: e, seg: s / 2, x: qx, z: qz, dx: ex / len, dz: ez / len, dist: d };
            }
          }
        }
    }
    return best;
  }
}
