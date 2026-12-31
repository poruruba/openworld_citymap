/**
 * How much damage there is, chosen on the title screen. A race goes by what its maker chose, whatever one's own is.
 */
export const DAMAGE_LEVELS = [
  { id: 'easy', name: 'イージー', rate: 1 },
  { id: 'normal', name: 'ノーマル', rate: 2 },
  { id: 'hard', name: 'ハード', rate: 4 },
  { id: 'super', name: 'スーパーハード', rate: 8 },
];
const KEY = 'citymap.damageLevel';
const find = (id: string | null | undefined) => DAMAGE_LEVELS.find((l) => l.id === id) ?? DAMAGE_LEVELS[1];

let ofRace: string | null = null;
export const setRaceLevel = (id: string | null) => (ofRace = id);
export const ownLevel = () => find(localStorage.getItem(KEY)).id;
export const setOwnLevel = (id: string) => localStorage.setItem(KEY, id);
export const levelName = (id: string | undefined) => find(id).name;
/** What every damage is multiplied by. */
export const damageRate = () => find(ofRace ?? ownLevel()).rate;
