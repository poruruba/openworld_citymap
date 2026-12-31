/** Keyboard shortcuts. */
import { $, ed, type Mode } from './state';
import { finishDraft, redo, removeSelected, undo } from './history';
import { finishLink } from './roadEdit';
import { refresh, setMode, showCursor } from './panel';
import { modelsOpen, openModels } from './models';
import { photoKey } from './photo';
import { save } from './file';
import { draw } from './draw';

const MODE_KEYS: Record<string, Mode> = {
  h: 'pan', v: 'select', b: 'building', g: 'green', w: 'water', a: 'bare', s: 'store',
  r: 'road', c: 'cut', x: 'erase', j: 'join', u: 'detach', l: 'lanes', t: 'type',
};

function down(e: KeyboardEvent) {
  const key = e.key.toLowerCase();
  // while a photo covers the map, the keys belong to it
  if (!$('stage').hidden) {
    photoKey(key);
    e.preventDefault();
    return;
  }
  if (e.ctrlKey || e.metaKey) {
    if (key === 's') { e.preventDefault(); $('height').blur(); save(); }
    else if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (key === 'y' || key === 'z') { e.preventDefault(); redo(); }
    return;
  }
  if (modelsOpen() || e.target instanceof HTMLSelectElement) return;
  if (e.code === 'Space') {
    e.preventDefault(); // not a press of the focused button, not a scroll
    ed.spaceHeld = true;
    showCursor();
    return;
  }
  if (e.target instanceof HTMLInputElement && e.target.type === 'number') {
    if (key === 'enter') e.target.blur();
    return;
  }
  if (Object.hasOwn(MODE_KEYS, key)) setMode(MODE_KEYS[key]);
  else if (key === 'm') openModels();
  else if (key === 'enter') { e.preventDefault(); if (ed.link.length) finishLink(); else finishDraft(); }
  else if (key === 'escape') { ed.draft = []; ed.link = []; ed.selected = null; refresh(); }
  else if (key === 'backspace' && ed.draft.length) { ed.draft.length -= 2; draw(); }
  else if (key === 'backspace' && ed.link.length) { ed.link.length -= 2; draw(); }
  else if (key === 'delete' || key === 'backspace') removeSelected();
}

const releaseSpace = () => {
  ed.spaceHeld = false;
  showCursor();
};

export function initKeyboard() {
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') releaseSpace();
  });
  window.addEventListener('blur', releaseSpace);
}
