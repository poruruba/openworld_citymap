/**
 * Gathering for a race on the title screen (time trial switched ON, in a LAN game). The maker names one and chooses a
 * distance, and it is on everyone's list at once. Others choose it there and press Start to join, and wait. The maker's
 * Start takes all of them into the game, on the map the course starts in.
 */
import { CELL_ID, cellUrl } from '../world/cells';
import { DISTANCES, courseName, length, pointName, randomCourse, setActive, type Course } from '../world/courses';
import { myKey, playerName } from './multi';
import { levelName, ownLevel } from '../core/damageLevel';

const WISH = 'citymap.raceWish';
/** The page was loaded again for the map of a race that is starting: go straight into the game. */
export const goingToRace = () => sessionStorage.getItem(WISH) !== null;
export const arrivedAtRace = () => sessionStorage.removeItem(WISH);

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** `waiting` is told whether this player has joined another's race and is waiting for it. */
export function raceChoice(start: () => void, waiting: (on: boolean) => void) {
  const wrap = document.createElement('div'), list = document.createElement('div'), note = document.createElement('div');
  const row = document.createElement('label');
  row.className = 'gfx';
  row.innerHTML = '<input type="radio" name="race" value=""><span>新しいレース</span><input type="text" maxlength="20" placeholder="レース名を入力" style="flex:1;font:inherit;padding:7px 10px;border-radius:8px;border:0">';
  const fresh = row.querySelector<HTMLInputElement>('[type=radio]')!, name = row.querySelector<HTMLInputElement>('[type=text]')!;
  const distances = document.createElement('div');
  distances.className = 'gfx';
  distances.innerHTML = '<span>距離</span>';
  const quit = document.createElement('button');
  quit.className = 'btn alt';
  quit.textContent = '参加をやめる';
  quit.style.display = 'none';
  wrap.append(list, row, distances, note, quit);
  let chosen = ''; // another's race picked in the list, joined or not yet

  let races: any[] = [], course: Course | null = null, id = 0, socket: WebSocket, gone = false;
  const tell = (m: object) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(m));
  const mine = () => races.find((r) => r.members.some((c: any) => c.id === id));
  const leave = () => {
    if (mine()) tell({ t: 'race-leave' });
  };
  quit.onclick = () => leave();
  /** Put the new race on the list, once it has both a name and a course. */
  const offer = () => {
    if (!course || !name.value.trim()) return;
    tell({ t: 'race-new', name: name.value.trim(), n: playerName(), course: { ...course, level: ownLevel() } });
  };
  window.addEventListener('damagelevel', offer);

  const paint = () => {
    const my = mine();
    list.innerHTML = races
      .filter((r) => r.state === 'open')
      .map((r) => `<label class="gfx"><input type="radio" name="race" value="${esc(r.name)}"${(my ? r === my : r.name === chosen) ? ' checked' : ''}><span><b>${esc(r.name)}</b> ｜ ${esc(pointName(r.course.start))} → ${esc(pointName(r.course.goal))}（直線 ${length(r.course.distance)}）<br>ダメージ: ${levelName(r.course.level)} ｜ 参加: ${r.members.map((c: any) => esc(c.name)).join('、')}</span></label>`)
      .join('');
    for (const input of list.querySelectorAll('input'))
      input.onchange = () => {
        chosen = input.value;
        if (my && my.name !== chosen) leave();
        else paint();
      };
    const joined = !!my && my.members[0].id !== id;
    waiting(joined);
    quit.style.display = joined ? '' : 'none';
    const picked = races.find((r) => r.name === chosen && r.state === 'open');
    note.textContent = !my
      ? picked ? '「スタート」を押すと参加します。' : course ? courseName(course) : ''
      : my.members[0].id === id
        ? `${courseName(my.course)} ／ 参加: ${my.members.map((c: any) => c.name).join('、')}。そろったら「スタート」を押してください。`
        : `開始待ちです。${my.members[0].name} さんが「スタート」を押すと始まります。`;
  };

  // a new one is not the one joined before: leave that
  fresh.onchange = name.onfocus = () => {
    fresh.checked = true;
    chosen = '';
    const my = mine();
    if (my && my.name !== name.value.trim()) leave();
  };
  name.onchange = () => {
    leave();
    offer();
  };
  for (const metres of DISTANCES) {
    const b = document.createElement('button');
    b.textContent = `約${metres / 1000}km`;
    b.onclick = async () => {
      fresh.checked = true;
      chosen = '';
      if (!name.value.trim()) return void (note.textContent = '先にレース名を入力してください。');
      for (const o of distances.querySelectorAll('button')) {
        o.disabled = true;
        o.classList.toggle('on', o === b);
      }
      note.textContent = 'コースを選んでいます…';
      course = await randomCourse(metres, 'prius');
      for (const o of distances.querySelectorAll('button')) o.disabled = false;
      setActive(course); // for the map picker to show
      if (!course) return void (note.textContent = `地図の中に、約${length(metres)}のコースが見つかりませんでした。`);
      note.textContent = courseName(course);
      offer();
    };
    distances.append(b);
  }

  /** The race is starting: into the game, on the map it starts in. */
  const enter = (to: Course) => {
    gone = true;
    socket.close();
    if (to.start.cell === CELL_ID) return start();
    sessionStorage.setItem(WISH, '1');
    location.assign(cellUrl(to.start.cell, to.start.name));
  };
  const connect = () => {
    socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/multi?watch=1&key=${myKey()}`);
    socket.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'hi') id = m.id;
      else if (m.t === 'races') {
        races = m.list;
        paint();
      } else if (m.t === 'race-error') note.textContent = m.text;
      else if (m.t === 'race-enter') enter(m.course);
    };
    socket.onclose = () => {
      if (!gone && wrap.isConnected) setTimeout(connect, 2000);
    };
  };
  connect();

  return {
    wrap,
    /** Switched off, or off to drive about: not waiting for any race. */
    leave,
    /** The title screen's Start: the maker takes everyone; another joins the race picked. Returns what to say. */
    start: () => {
      const my = mine();
      if (!my) {
        if (!races.some((r) => r.name === chosen && r.state === 'open')) return 'レースを選ぶか、レース名を入力して距離を選んでください。';
        tell({ t: 'race-join', name: chosen, n: playerName() });
        return '';
      }
      if (my.members[0].id !== id) return '';
      tell({ t: 'race-go' });
      return 'プレイ画面に移ります…';
    },
  };
}
