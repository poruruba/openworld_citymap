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

// ------------------------------------------------------------------ races: gathered on the title screen, started by the maker
// 'open' (to be joined) -> 'starting' (all are loading the game) -> 'running' (counted down)
const wss = new WebSocketServer({ server, path: '/multi', maxPayload: 2048 });
const races = new Map(); // by name; the first of the members is the maker
const GRACE = 120e3; // how long a place is kept for a page that is loading a map
const LOADING = 90e3; // how long the others wait for one who is slow to load
const word = (v, most) => String(v ?? '').trim().slice(0, most);
const send = (socket, message) => socket.readyState === 1 && socket.send(JSON.stringify(message));
const point = (p) => p && [p.x, p.z, p.heading].every(Number.isFinite) && { cell: word(p.cell, 40), name: word(p.name, 60), spot: word(p.spot, 60), x: p.x, z: p.z, heading: p.heading, rise: 0 };

function tellRaces() {
  const list = [...races.values()].map((r) => ({
    name: r.name, course: r.course, state: r.state, results: r.results,
    members: r.members.map((c) => ({ id: c.id, name: c.racer, color: c.color, ready: !!c.ready })),
  }));
  for (const c of wss.clients) send(c, { t: 'races', list });
}

/** Count down, for those who are loaded; one who still is not is left out. */
function begin(race) {
  clearTimeout(race.timer);
  for (const c of race.members.filter((c) => !c.ready)) {
    c.race = null;
    race.results.push({ id: c.id, name: c.racer, color: c.color, retired: true });
  }
  race.members = race.members.filter((c) => c.ready);
  race.state = 'running';
  race.members.forEach((c, grid) => send(c, { t: 'race-start', name: race.name, course: race.course, grid }));
  settle(race);
}

/** Tell how things stand; a race that is over (or empty) is told once more, then gone, and its name is free again. */
function settle(race) {
  const over = !race.members.length || (race.state === 'running' && race.members.every((c) => race.results.some((r) => r.id === c.id)));
  tellRaces();
  if (!over) return;
  clearTimeout(race.timer);
  for (const c of race.members) c.race = null;
  races.delete(race.name);
  tellRaces();
}

function leaveRace(socket) {
  const race = socket.race;
  if (!race) return;
  clearTimeout(socket.timer);
  socket.race = null;
  race.members = race.members.filter((c) => c !== socket);
  if (race.state === 'running' && !race.results.some((r) => r.id === socket.id)) race.results.push({ id: socket.id, name: socket.racer, color: socket.color, retired: true });
  if (race.state === 'starting' && race.members.length && race.members.every((c) => c.ready)) begin(race);
  else settle(race);
}

/** A page that comes back (the same tab, by its key) takes over the place it had. */
function comeBack(socket) {
  for (const race of races.values()) {
    const i = race.members.findIndex((c) => c !== socket && c.key === socket.key);
    if (i < 0) continue;
    const old = race.members[i];
    clearTimeout(old.timer);
    old.race = null;
    Object.assign(socket, { id: old.id, racer: old.racer, color: old.color, race });
    race.members[i] = socket;
  }
}

function raceMessage(socket, m) {
  const race = socket.race;
  if (m.t === 'race-new') {
    const name = word(m.name, 20), start = point(m.course?.start), goal = point(m.course?.goal);
    if (!name || !start || !goal || !Number.isFinite(m.course.distance)) return;
    const course = { start, goal, distance: m.course.distance, level: word(m.course.level, 10) };
    const same = races.get(name);
    if (same) {
      // the maker choosing the course again
      if (same !== race || same.members[0] !== socket || same.state !== 'open') return send(socket, { t: 'race-error', text: '同じ名前のレースがあります。' });
      same.course = course;
      return tellRaces();
    }
    leaveRace(socket);
    socket.racer = word(m.n, 12) || `プレイヤー${socket.id}`;
    const made = { name, course, members: [socket], state: 'open', results: [] };
    races.set(name, made);
    socket.race = made;
    tellRaces();
  } else if (m.t === 'race-join') {
    const to = races.get(word(m.name, 20));
    if (to && to === race) return;
    if (!to || to.state !== 'open') return send(socket, { t: 'race-error', text: 'そのレースには参加できません。' });
    leaveRace(socket);
    socket.racer = word(m.n, 12) || `プレイヤー${socket.id}`;
    to.members.push(socket);
    socket.race = to;
    tellRaces();
  } else if (m.t === 'race-leave') leaveRace(socket);
  else if (m.t === 'race-go' && race?.state === 'open' && race.members[0] === socket) {
    race.state = 'starting';
    for (const c of race.members) c.ready = false;
    race.timer = setTimeout(() => begin(race), LOADING);
    for (const c of race.members) send(c, { t: 'race-enter', name: race.name, course: race.course });
    tellRaces();
  } else if (m.t === 'race-ready' && race?.state === 'starting') {
    socket.ready = true;
    if (race.members.every((c) => c.ready)) begin(race);
    else tellRaces();
  } else if (m.t === 'race-done' && race?.state === 'running' && [m.time, m.damage].every(Number.isFinite) && !race.results.some((r) => r.id === socket.id)) {
    race.results.push({ id: socket.id, name: socket.racer, color: socket.color, time: m.time, damage: m.damage });
    settle(race);
  }
}

// ------------------------------------------------------------------ connections: title screens, and games passing positions on
const COLOR_COUNT = 8; // as many as src/net/multi.ts has
let next = 1;
const others = (from) => [...wss.clients].filter((c) => c !== from && c.cell === from.cell && c.readyState === 1);
wss.on('connection', (socket, req) => {
  const asked = new URL(req.url, 'https://x').searchParams;
  const title = asked.has('watch'); // a title screen: it can gather for a race, but is not in the town
  socket.id = next++;
  socket.cell = title ? '' : (asked.get('cell') ?? '');
  socket.key = asked.get('key') || `#${socket.id}`;
  comeBack(socket);
  if (!title) {
    // a colour nobody else has, the one they had before if it is free
    const taken = new Set([...wss.clients].filter((c) => c !== socket && c.cell).map((c) => c.color));
    const before = Number(asked.get('color') ?? NaN);
    const free = [...Array(COLOR_COUNT).keys()].filter((c) => !taken.has(c));
    socket.color = free.includes(before) ? before : (free[0] ?? socket.id % COLOR_COUNT);
  }
  send(socket, { t: 'hi', id: socket.id, c: socket.color });
  socket.on('message', (data) => {
    let m;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (typeof m?.t === 'string' && m.t.startsWith('race-')) return raceMessage(socket, m);
    if (m?.t !== 's' || title) return;
    const text = JSON.stringify({ ...m, id: socket.id, c: socket.color });
    for (const c of others(socket)) c.send(text);
  });
  tellRaces();
  socket.on('close', () => {
    // waiting to be started, closing the page is leaving; once started, the next page takes the place over
    if (socket.race && socket.race.state !== 'open') socket.timer = setTimeout(() => leaveRace(socket), GRACE);
    else leaveRace(socket);
    if (!title) for (const c of others(socket)) send(c, { t: 'bye', id: socket.id });
  });
  socket.on('error', () => socket.close());
});

server.listen(port, host, () => {
  console.log(`\nLAN 対戦サーバーを起動しました（地図 ${maps.length} 件）。止めるには Ctrl+C。`);
  console.log(`  この PC:  https://localhost:${port}/`);
  if (host === '0.0.0.0') for (const a of reachable.length ? reachable : addresses) console.log(`  参加する人: https://${a}:${port}/`);
  console.log('初めて開くときは証明書の警告が出ます。「詳細設定」から先へ進んでください。');
});
