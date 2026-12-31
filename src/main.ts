import { Game } from './Game';
import { createRenderer } from './engine';
import { loadWorld } from './world/WorldData';
import { loadPeople } from './entities/People';
import { CELL_ID, CELL_NAME, cellUrl } from './world/cells';
import { savedMaps } from './world/saved';
import { showFirstMap } from './ui/firstMap';
import { showTitle } from './ui/Hud';
import { detectMulti } from './net/multi';
import { goingToRace } from './net/lobby';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const ui = document.getElementById('ui') as HTMLElement;
// ?shot=x,z,span: take one picture for the map editor, which has this page in a hidden frame
const shot = new URLSearchParams(location.search).get('shot')?.split(',').map(Number);
const forShot = shot?.length === 3 && shot.every(Number.isFinite);
// ?enter=x,z,heading,mode,kind,time,weather: driven (or walked, or flown) in from the map next door, so no title screen
const enter = new URLSearchParams(location.search).get('enter')?.split(',');

function load() {
  ui.innerHTML = `<div class="loading">${CELL_NAME}を読み込み中…</div>`;
  Promise.all([
    loadWorld(),
    loadPeople(),
    createRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }),
  ])
    .then(([data, , renderer]) => {
      ui.innerHTML = '';
      const game = new Game(canvas, ui, data, renderer);
      if (forShot) {
        ui.hidden = true;
        game.modelsReady.then(() => game.snapshot(shot![0], shot![1], shot![2])).then((images) => window.parent.postMessage({ snapshots: images }, location.origin));
      } else {
        game.start();
        game.beginPlay();
        if (enter) {
          const [x, z, heading] = enter.map(Number);
          if ([x, z, heading].every(Number.isFinite)) game.enterAt(x, z, heading, enter[3] ?? 'foot', enter[4] ?? '', enter[7] ? Number(enter[7]) : undefined, Number(enter[8]) || 0, Number(enter[9]) || 0);
          if (enter.length > 6) game.env.carryOver(Number(enter[5]), enter[6]);
          // a reload from here on starts at the title again
          const u = new URL(location.href);
          u.searchParams.delete('enter');
          history.replaceState(null, '', u);
        }
        game.trial.resume(!!enter);
        game.race?.resume(!!enter);
      }
      // exposed for debugging and automated browser checks
      (window as any).__game = game;
    })
    .catch((err) => {
      ui.innerHTML = '<div class="loading">マップデータを読み込めませんでした: ' + String(err) + '</div>';
    });
}

detectMulti().then(() => {
  if (forShot || enter) return load();
  return savedMaps().then((maps) => {
    if (!maps.length) return showFirstMap(ui);
    // the map the address asks for (or the usual one) is not here: play one that is
    if (!maps.some((m) => m.id === CELL_ID)) return location.replace(cellUrl(maps[0].id, maps[0].name));
    // here because a race joined on the title screen is starting on this map
    if (goingToRace()) return load();
    showTitle(ui, () => {
      // full screen has to be asked for while the click still counts; loading takes longer than that
      document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
      load();
    });
  });
});
