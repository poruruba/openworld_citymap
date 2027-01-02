import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { modelFiles } from './tools/models_server';

const PLACE_ID = /^p(\d{7})_(\d{8})$/; // see src/world/cells.ts

/**
 * Downloads the map of a place chosen anywhere in Japan (src/ui/japanPicker.ts) into public/maps/<id>/ by
 * running the tools/ scripts, so it needs Python with numpy, requests and Pillow. Dev server only.
 */
function placeDownload(): Plugin {
  const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
  const log = (text: string) => console.log(`[地図ダウンロード] ${text}`);
  /** Runs a tools/ script, passing on what it prints to this console as it goes. */
  const python = (script: string, id: string) =>
    new Promise<void>((done, failed) => {
      const env = { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1' };
      const child = spawn(process.env.PYTHON || 'python', [path('./tools/' + script), id], { cwd: path('./'), timeout: 15 * 60_000, env });
      let errors = '';
      child.stdout.setEncoding('utf8').on('data', (text: string) => process.stdout.write(text));
      child.stderr.setEncoding('utf8').on('data', (text: string) => {
        errors += text;
        process.stderr.write(text);
      });
      child.on('error', failed); // python itself could not be started
      child.on('close', (code) => {
        if (code === 0) return done();
        if (errors.includes('NOROADS')) return failed(new Error('この場所には道も歩道もありません。別の場所を選んでください。'));
        failed(new Error(errors.trim().split('\n').pop() || `${script} が終了コード ${code} で止まりました`));
      });
    });
  /** code -> '横浜市西区' and so on, from the table GSI's own map uses. */
  const municipalities = async () => {
    const js = await (await fetch('https://maps.gsi.go.jp/js/muni.js', { signal: AbortSignal.timeout(10_000) })).text();
    const rows = js.matchAll(/MUNI_ARRAY\["(\d+)"\]\s*=\s*'\d+,[^,]*,\d+,([^']*)'/g);
    return new Map(Array.from(rows, (m) => [Number(m[1]), m[2].replace(/\s/g, '')]));
  };
  /** The address at one point: null out at sea. */
  const addressAt = async (lat: number, lon: number) => {
    try {
      const r = await fetch(`https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${lat}&lon=${lon}`, { signal: AbortSignal.timeout(10_000) });
      return ((await r.json()) as any).results ?? null;
    } catch {
      return null;
    }
  };
  /** The address there (city, ward and town), for the menus. */
  const nameOf = async (lat: number, lon: number) => {
    let at = await addressAt(lat, lon);
    // the middle of the square may be water (a harbour, a river): look further and further around it
    for (let r = 300; !at && r <= 1500; r += 300)
      for (let k = 0; !at && k < 8; k++)
        at = await addressAt(lat + (r * Math.cos((k * Math.PI) / 4)) / 110920, lon + (r * Math.sin((k * Math.PI) / 4)) / (111320 * Math.cos((lat * Math.PI) / 180)));
    const town = at?.lv01Nm && at.lv01Nm !== '－' ? String(at.lv01Nm) : '';
    const city = at ? ((await municipalities().catch(() => null))?.get(Number(at.muniCd)) ?? '') : '';
    return city + town || `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
  };
  let busy = false;
  return {
    name: 'place-download',
    apply: 'serve',
    configureServer(server) {
      // the buildings of a saved map replaced by those of PLATEAU, asked for in the editor
      server.middlewares.use('/__places/plateau', (req, res) => {
        const fail = (code: number, message: string) => {
          res.statusCode = code;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(message);
        };
        const origin = req.headers.origin;
        if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return fail(405, 'POST JSON only');
        if (origin && new URL(origin).host !== req.headers.host) return fail(403, 'cross-origin');
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', async () => {
          try {
            const { id } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (typeof id !== 'string' || !PLACE_ID.test(id)) return fail(400, 'unknown map');
            if (busy) return fail(409, 'ほかの地図を取得中です。終わってからもう一度試してください。');
            busy = true;
            try {
              log(`PLATEAU を適用 ${id}`);
              await python('fetch_plateau.py', id);
            } finally {
              busy = false;
            }
            res.end('ok');
          } catch (err) {
            fail(500, err instanceof Error ? err.message : String(err));
          }
        });
      });
      // what is kept beside a saved map, fetched again: asked for in the editor. map.json and stores.json, which
      // the editor changes, are left alone; the files as they were are kept in map_backups/<id>/before_update/
      server.middlewares.use('/__places/update', (req, res) => {
        const fail = (code: number, message: string) => {
          res.statusCode = code;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(message);
        };
        const origin = req.headers.origin;
        if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return fail(405, 'POST JSON only');
        if (origin && new URL(origin).host !== req.headers.host) return fail(403, 'cross-origin');
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', async () => {
          try {
            const { id } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (typeof id !== 'string' || !PLACE_ID.test(id) || !existsSync(path(`./public/maps/${id}/map.json`))) return fail(400, 'unknown map');
            if (busy) return fail(409, 'ほかの地図を取得中です。終わってからもう一度試してください。');
            busy = true;
            const failed: string[] = [];
            try {
              log(`追加データを更新 ${id}`);
              mkdirSync(path(`./map_backups/${id}/before_update`), { recursive: true });
              for (const [what, script, file] of [
                ['料金所', 'fetch_tolls.py', 'tolls.json'],
                ['分岐の行き先', 'fetch_forks.py', 'forks.json'],
                ['ガソリンスタンド', 'fetch_fuel.py', 'fuel.json'],
                ['トンネル', 'fetch_tunnels.py', 'tunnels.json'],
                ['施設', 'fetch_spots.py', 'spots.json'],
              ]) {
                const from = path(`./public/maps/${id}/${file}`);
                if (existsSync(from)) copyFileSync(from, path(`./map_backups/${id}/before_update/${file}`));
                log(`${what}を取得中`);
                await python(script, id).catch(() => failed.push(what));
              }
            } finally {
              busy = false;
            }
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ failed }));
          } catch (err) {
            fail(500, err instanceof Error ? err.message : String(err));
          }
        });
      });
      server.middlewares.use('/__places/add', (req, res) => {
        const fail = (code: number, message: string) => {
          res.statusCode = code;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(message);
        };
        const origin = req.headers.origin;
        if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return fail(405, 'POST JSON only');
        if (origin && new URL(origin).host !== req.headers.host) return fail(403, 'cross-origin');
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', async () => {
          try {
            const { id } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const m = typeof id === 'string' ? PLACE_ID.exec(id) : null;
            const lat = Number(m?.[1]) / 1e5, lon = Number(m?.[2]) / 1e5;
            if (!(lat >= 20 && lat <= 46 && lon >= 122 && lon <= 154)) return fail(400, '日本の中の場所を選んでください。');
            const index = path('./public/maps/index.json');
            const read = (): { id: string; name: string; lat: number; lon: number }[] => (existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')) : []);
            let place = read().find((p) => p.id === id);
            if (!place) {
              if (busy) return fail(409, 'ほかの場所をダウンロード中です。終わってからもう一度試してください。');
              busy = true;
              const started = Date.now();
              try {
                log(`開始 ${id}（緯度 ${lat} 経度 ${lon}）`);
                await python('fetch_map.py', id);
                log('店舗を取得中');
                await python('fetch_stores.py', id).catch(() => log('店舗は取得できませんでした（店なしで続けます）'));
                log('料金所を取得中');
                await python('fetch_tolls.py', id).catch(() => log('料金所は取得できませんでした（料金所なしで続けます）'));
                await python('fetch_forks.py', id).catch(() => log('分岐の行き先は取得できませんでした（案内標識なしで続けます）'));
                await python('fetch_fuel.py', id).catch(() => log('ガソリンスタンドは取得できませんでした（なしで続けます）'));
                log('トンネルを取得中');
                await python('fetch_tunnels.py', id).catch(() => log('トンネルは取得できませんでした（トンネルなしで続けます）'));
                log('施設を取得中');
                await python('fetch_spots.py', id).catch(() => log('施設は取得できませんでした（タイムトライアルの候補になりません）'));
                place = { id, name: await nameOf(lat, lon), lat, lon };
                writeFileSync(index, JSON.stringify([...read(), place]));
                log(`完了 ${place.name}（${Math.round((Date.now() - started) / 1000)}秒）`);
              } catch (err) {
                log(`失敗: ${err instanceof Error ? err.message : String(err)}`);
                throw err;
              } finally {
                busy = false;
              }
            }
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(place));
          } catch (err) {
            fail(500, err instanceof Error ? err.message : String(err));
          }
        });
      });
    },
  };
}

/**
 * Save endpoint of the map editor (editor.html). Dev server only; the built game has no way to write.
 * Each map cell (?cell=, see src/world/cells.ts) is saved on its own. The files as they were before the first save are
 * kept in map_backups/<cell>/original/, and the ones before the latest save in map_backups/<cell>/previous/.
 */
function mapEditorSave(): Plugin {
  const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
  const isOutline = (p: unknown) => Array.isArray(p) && p.length >= 6 && p.length % 2 === 0 && p.every(Number.isFinite);
  return {
    name: 'map-editor-save',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__editor/save', (req, res) => {
        const fail = (code: number, message: string) => {
          res.statusCode = code;
          res.end(message);
        };
        // only this server's own pages may write
        const origin = req.headers.origin;
        if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return fail(405, 'POST JSON only');
        if (origin && new URL(origin).host !== req.headers.host) return fail(403, 'cross-origin');
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const cell = new URL(req.url ?? '', 'http://x').searchParams.get('cell') ?? '';
            if (!PLACE_ID.test(cell)) return fail(400, 'unknown map');
            const data = `./public/maps/${cell}/`;
            const { buildings, green, water, bare, stores, nodes, edges, base, waterBase, bareBase, models, landmarks, plateau } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const valid =
              Array.isArray(buildings) && buildings.every((b) => Number.isFinite(b[0]) && isOutline(b[1])) &&
              Array.isArray(green) && green.every(isOutline) &&
              Array.isArray(water) && water.every(isOutline) &&
              Array.isArray(bare) && bare.every(isOutline) &&
              Array.isArray(stores) && stores.every((s) => typeof s[0] === 'string' && Number.isFinite(s[1]) && Number.isFinite(s[2]));
            if (!valid) return fail(400, 'invalid map data');
            const placed = models === undefined || (Array.isArray(models) && models.every((m) =>
              typeof m?.file === 'string' && /^[^\\/]+\.glb$/.test(m.file) && [m.x, m.z, m.rot, m.width].every(Number.isFinite) && m.width > 0));
            if (!placed) return fail(400, 'invalid model data');
            if (landmarks !== undefined && !(Array.isArray(landmarks) && landmarks.every((l) => typeof l?.kind === 'string' && [l.x, l.z, l.dir].every(Number.isFinite) && (l.height === undefined || Number.isFinite(l.height)))))
              return fail(400, 'invalid landmark data');
            for (const dir of ['original', 'previous']) {
              mkdirSync(path(`./map_backups/${cell}/${dir}`), { recursive: true });
              for (const name of ['map.json', 'stores.json', 'models.json', 'landmarks.json']) {
                const from = path(data + name), to = path(`./map_backups/${cell}/${dir}/${name}`);
                if (existsSync(from) && (dir === 'previous' || !existsSync(to))) copyFileSync(from, to);
              }
            }
            const file = path(data + 'map.json');
            const map = JSON.parse(readFileSync(file, 'utf8'));
            // water added to the file since the page was opened would be lost
            if (waterBase !== (map.water?.length ?? 0) || bareBase !== (map.bare?.length ?? 0)) return fail(409, 'the map has changed: reload the editor');
            // the whole road network, since cutting a road adds to both lists and roads can be removed
            if (edges !== undefined) {
              const count = Array.isArray(nodes) && nodes.length % 2 === 0 && nodes.every(Number.isFinite) ? nodes.length / 2 : 0;
              const isNode = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < count;
              const ok = count > 0 && Array.isArray(edges) && edges.length > 0 && edges.every((e) =>
                Array.isArray(e) && (e.length === 9 || (e.length === 10 && [1, 2, 3].includes(e[9]))) && isNode(e[0]) && isNode(e[1]) && e.slice(2, 7).every(Number.isFinite) &&
                Array.isArray(e[7]) && e[7].length >= 4 && e[7].length % 2 === 0 && e[7].every(Number.isFinite) &&
                Number.isInteger(e[8]) && e[8] >= 0 && e[8] <= 5);
              if (!ok) return fail(400, 'invalid road data');
              if (base !== map.edges.length) return fail(409, 'the map has changed: reload the editor');
              map.nodes = nodes;
              map.edges = edges;
            }
            // edits read from a file bring along whether their buildings are PLATEAU's; a plain save leaves the note be
            if (plateau === null) delete map.plateau;
            else if (typeof plateau === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(plateau)) map.plateau = plateau;
            writeFileSync(file, JSON.stringify({ ...map, buildings, green, water, bare }));
            writeFileSync(path(data + 'stores.json'), JSON.stringify(stores));
            // no file for a map that never had a model
            if (models && (models.length || existsSync(path(data + 'models.json')))) writeFileSync(path(data + 'models.json'), JSON.stringify(models));
            if (landmarks) writeFileSync(path(data + 'landmarks.json'), JSON.stringify(landmarks.map(({ kind, x, z, dir, height }) => ({ kind, x, z, dir, height }))));
            res.end('ok');
          } catch (err) {
            fail(500, String(err));
          }
        });
      });
    },
  };
}

// Relative base so the build works both at the domain root and under a
// sub-path such as GitHub Pages (https://<user>.github.io/<repo>/).
export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 800 },
  plugins: [mapEditorSave(), placeDownload(), modelFiles()],
});
