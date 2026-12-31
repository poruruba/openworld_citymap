/**
 * For the map editor, dev server only: lists the models in public/models/ and takes in new ones, thinning and packing
 * them with gltfpack on the way.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const TRIANGLES = 120_000; // what a model is thinned to, at most
const path = (p: string) => fileURLToPath(new URL('../' + p, import.meta.url));

function read(file: string): any {
  const data = readFileSync(file);
  if (data.toString('latin1', 0, 4) !== 'glTF') throw new Error('GLB ファイルではありません。');
  return JSON.parse(data.toString('utf8', 20, 20 + data.readUInt32LE(12)));
}
const triangles = (g: any) =>
  (g.meshes ?? []).flatMap((m: any) => m.primitives).reduce((n: number, p: any) => n + g.accessors[p.indices ?? p.attributes.POSITION].count / 3, 0);

/** Width (x) and depth (z) of the whole model, in its own units: the editor only needs their proportion. */
function footprint(g: any): [number, number] {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const visit = (i: number, above: ((p: number[]) => number[])[]) => {
    const n = g.nodes[i];
    const here = (p: number[]) => {
      if (n.matrix) {
        const m = n.matrix;
        return [0, 1, 2].map((r) => m[r] * p[0] + m[r + 4] * p[1] + m[r + 8] * p[2] + m[r + 12]);
      }
      const [x, y, z] = p.map((v, k) => v * (n.scale?.[k] ?? 1));
      const [qx, qy, qz, qw] = n.rotation ?? [0, 0, 0, 1];
      const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
      const r = [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx];
      return r.map((v, k) => v + (n.translation?.[k] ?? 0));
    };
    const chain = [here, ...above];
    for (const p of g.meshes?.[n.mesh]?.primitives ?? []) {
      const a = g.accessors[p.attributes.POSITION];
      for (let c = 0; c < 8; c++) {
        const q = chain.reduce((v, f) => f(v), [0, 1, 2].map((k) => (c & (1 << k) ? a.max : a.min)[k]));
        q.forEach((v, k) => {
          lo[k] = Math.min(lo[k], v);
          hi[k] = Math.max(hi[k], v);
        });
      }
    }
    for (const child of n.children ?? []) visit(child, chain);
  };
  for (const i of g.scenes[g.scene ?? 0].nodes) visit(i, []);
  return [hi[0] - lo[0], hi[2] - lo[2]];
}

const gltfpack = (args: string[]) =>
  new Promise<void>((done, failed) => {
    const child = spawn(process.execPath, [path('node_modules/gltfpack/cli.js'), ...args], { timeout: 10 * 60_000 });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', failed);
    child.on('close', (code) => (code === 0 ? done() : failed(new Error(out.trim().split('\n').pop() || 'gltfpack が失敗しました'))));
  });

export function modelFiles(): Plugin {
  return {
    name: 'model-files',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__models/list', (_req, res) => {
        const dir = path('public/models');
        const list = (existsSync(dir) ? readdirSync(dir) : []).filter((f) => f.endsWith('.glb')).flatMap((file) => {
          try {
            const [w, d] = footprint(read(`${dir}/${file}`));
            return [{ file, w, d }];
          } catch {
            return []; // not a model this can read
          }
        });
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(list));
      });
      // a model coming back with the edits of a map (src/editor/transfer.ts): kept as it is, under its own name
      server.middlewares.use('/__models/restore', (req, res) => {
        const fail = (code: number, message: string) => {
          res.statusCode = code;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(message);
        };
        const origin = req.headers.origin;
        if (req.method !== 'POST' || req.headers['content-type'] !== 'application/octet-stream') return fail(405, 'POST a GLB only');
        if (origin && new URL(origin).host !== req.headers.host) return fail(403, 'cross-origin');
        const name = new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? '';
        if (!/^[\p{L}\p{N}_-]+\.glb$/u.test(name)) return fail(400, 'モデルの名前が正しくありません。');
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const data = Buffer.concat(chunks), to = path('public/models/' + name);
            if (data.toString('latin1', 0, 4) !== 'glTF') return fail(400, 'GLB ファイルではありません。');
            // never over a model that is here already: a different one of the same name stops the import
            if (existsSync(to)) return data.equals(readFileSync(to)) ? res.end('ok') : fail(409, `同じ名前の別のモデル ${name} がすでにあります。`);
            mkdirSync(path('public/models'), { recursive: true });
            writeFileSync(to, data);
            res.end('ok');
          } catch (err) {
            fail(500, err instanceof Error ? err.message : String(err));
          }
        });
      });
      server.middlewares.use('/__models/import', (req, res) => {
        const fail = (code: number, message: string) => {
          res.statusCode = code;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(message);
        };
        // only this server's own pages may write
        const origin = req.headers.origin;
        if (req.method !== 'POST' || req.headers['content-type'] !== 'application/octet-stream') return fail(405, 'POST a GLB only');
        if (origin && new URL(origin).host !== req.headers.host) return fail(403, 'cross-origin');
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', async () => {
          const source = path('tools/.cache/import.glb');
          try {
            mkdirSync(path('tools/.cache'), { recursive: true });
            mkdirSync(path('public/models'), { recursive: true });
            writeFileSync(source, Buffer.concat(chunks));
            const count = triangles(read(source));
            // a new name each time, so a model already placed is never changed under it
            const asked = new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? '';
            const stem = asked.replace(/\.glb$/i, '').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60) || 'model';
            let file = `${stem}.glb`;
            for (let i = 2; existsSync(path('public/models/' + file)); i++) file = `${stem}-${i}.glb`;
            const to = path('public/models/' + file);
            await gltfpack(['-i', source, '-o', to, '-cc', ...(count > TRIANGLES ? ['-si', String(TRIANGLES / count)] : [])]);
            const after = read(to), [w, d] = footprint(after);
            console.log(`[モデル取り込み] ${file}: 三角形 ${Math.round(count)} -> ${Math.round(triangles(after))}`);
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ file, w, d, before: Math.round(count), after: Math.round(triangles(after)) }));
          } catch (err) {
            fail(500, err instanceof Error ? err.message : String(err));
          } finally {
            rmSync(source, { force: true });
          }
        });
      });
    },
  };
}
