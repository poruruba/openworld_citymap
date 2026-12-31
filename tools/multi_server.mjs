/**
 * The server for playing together on one LAN: builds the game, serves it with the maps of this computer over HTTPS, and
 * passes each player's position on to the others on the same map. It writes nothing but its own certificate and build.
 *
 *   npm run multi                          every map that is here
 *   npm run multi -- --maps p35_139,...    only these (the folder names in public/maps)
 *   options: --port 8443, --host 0.0.0.0, --no-build
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import selfsigned from 'selfsigned';
import { build } from 'vite';
import { WebSocketServer } from 'ws';

const root = fileURLToPath(new URL('..', import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const port = Number(arg('port', 8443)), host = arg('host', '0.0.0.0'), only = arg('maps', '')?.split(',').filter(Boolean);

const dist = join(root, 'dist_multi'), pub = join(root, 'public');
if (!process.argv.includes('--no-build')) await build({ root, logLevel: 'warn', publicDir: false, build: { outDir: dist, emptyOutDir: true } });

const all = JSON.parse(readFileSync(join(pub, 'maps/index.json'), 'utf8'));
const maps = only.length ? all.filter((m) => only.includes(m.id)) : all;
if (!maps.length) throw new Error('配る地図がありません。--maps の指定を確かめてください。');
const served = new Set(maps.map((m) => m.id));

// ------------------------------------------------------------------ certificate, made again when the addresses change
const addresses = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
// the ones to tell others: not those of virtual switches (Hyper-V, WSL, VirtualBox, VMware, Docker, VPN), nor self-assigned
const VIRTUAL = /vEthernet|Hyper-V|WSL|VirtualBox|VMware|VMnet|docker|^veth|^br-|^virbr|TAP|TUN|VPN/i;
const reachable = Object.entries(networkInterfaces())
  .filter(([name]) => !VIRTUAL.test(name))
  .flatMap(([, list]) => list)
  .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.') && !a.mac.startsWith('0a:00:27')) // the last: VirtualBox
  .map((a) => a.address);
const certDir = join(root, 'tools/.cache/multi'), certFile = join(certDir, 'cert.json');
let cert = existsSync(certFile) ? JSON.parse(readFileSync(certFile, 'utf8')) : null;
if (!cert || addresses.some((a) => !cert.addresses.includes(a))) {
  const altNames = [{ type: 2, value: 'localhost' }, ...['127.0.0.1', ...addresses].map((ip) => ({ type: 7, ip }))];
  const notAfterDate = new Date(Date.now() + 365 * 86400e3);
  const made = await selfsigned.generate([{ name: 'commonName', value: 'City Map LAN' }], { keySize: 2048, algorithm: 'sha256', notAfterDate, extensions: [{ name: 'subjectAltName', altNames }] });
  cert = { key: made.private, cert: made.cert, addresses };
  mkdirSync(certDir, { recursive: true });
  writeFileSync(certFile, JSON.stringify(cert));
}

// ------------------------------------------------------------------ files
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary' };

/** The file of `dir` at the address path, or null; never one outside `dir`. */
function fileIn(dir, path) {
  const file = normalize(join(dir, path));
  return file.startsWith(normalize(dir + sep)) && existsSync(file) && statSync(file).isFile() ? file : null;
}

const server = createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
  const end = (code, type, body) => {
    res.writeHead(code, { 'Content-Type': type });
    res.end(body);
  };
  let path;
  try {
    path = decodeURIComponent(new URL(req.url, 'https://x').pathname);
  } catch {
    return end(400, 'text/plain', 'bad address');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return end(405, 'text/plain', 'GET only');
  if (path === '/multi.json') return end(200, 'application/json', '{"multi":true}');
  if (path === '/maps/index.json') return end(200, 'application/json', JSON.stringify(maps));
  if (path === '/') path = '/index.html';
  const map = path.match(/^\/maps\/([^/\\]+)\//);
  let file = null;
  if (map) file = served.has(map[1]) ? fileIn(pub, path) : null;
  else if (path.startsWith('/models/')) file = fileIn(pub, path);
  else if (path !== '/editor.html') file = fileIn(dist, path) ?? fileIn(pub, path.startsWith('/maps/') ? '/-' : path);
  if (!file) return end(404, 'text/plain', 'not found');
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Length': statSync(file).size, 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
});

// ------------------------------------------------------------------ passing positions on
const wss = new WebSocketServer({ server, path: '/multi', maxPayload: 2048 });
const COLOR_COUNT = 8; // as many as src/net/multi.ts has
let next = 1;
const others = (from) => [...wss.clients].filter((c) => c !== from && c.cell === from.cell && c.readyState === 1);
wss.on('connection', (socket, req) => {
  socket.id = next++;
  const asked = new URL(req.url, 'https://x').searchParams;
  socket.cell = asked.get('cell') ?? '';
  // a colour nobody else has, the one they had before if it is free
  const taken = new Set([...wss.clients].filter((c) => c !== socket).map((c) => c.color));
  const before = Number(asked.get('color') ?? NaN);
  const free = [...Array(COLOR_COUNT).keys()].filter((c) => !taken.has(c));
  socket.color = free.includes(before) ? before : (free[0] ?? socket.id % COLOR_COUNT);
  socket.send(JSON.stringify({ t: 'hi', id: socket.id, c: socket.color }));
  socket.on('message', (data) => {
    let m;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (m?.t !== 's') return;
    const text = JSON.stringify({ ...m, id: socket.id, c: socket.color });
    for (const c of others(socket)) c.send(text);
  });
  socket.on('close', () => {
    for (const c of others(socket)) c.send(JSON.stringify({ t: 'bye', id: socket.id }));
  });
  socket.on('error', () => socket.close());
});

server.listen(port, host, () => {
  console.log(`\nLAN 対戦サーバーを起動しました（地図 ${maps.length} 件）。止めるには Ctrl+C。`);
  console.log(`  この PC:  https://localhost:${port}/`);
  if (host === '0.0.0.0') for (const a of reachable.length ? reachable : addresses) console.log(`  参加する人: https://${a}:${port}/`);
  console.log('初めて開くときは証明書の警告が出ます。「詳細設定」から先へ進んでください。');
});
