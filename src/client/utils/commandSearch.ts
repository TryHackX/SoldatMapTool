export interface PaletteCommand {
  id: string;
  /** The name the button or the entry of a list has on the screen */
  label: string;
  category: string;
  shortcut?: string;
  /** Other words people would type for it */
  words?: string;
  /** Why it cannot be used now */
  missing?: string | null;
  run: () => void;
}

const RECENT_KEY = 'soldat-map-studio.commands.v1', MOST_RECENT = 5;

/** Small letters without accents, so that words are also found when they are typed without them */
export const plain = (text: string): string => text.toLowerCase().replaceAll('ł', 'l').normalize('NFD').replace(/\p{M}/gu, '');

export function recentCommands(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : [];
  } catch { return []; }
}
export function rememberCommand(id: string): void {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentCommands().filter((one) => one !== id)].slice(0, 20))); }
  catch { /* Without a storage the order stays as it is. */ }
}

/** The commands for what was typed, the best fit first. Without a text the last five used stand first. */
export function findCommands(commands: PaletteCommand[], typed: string): PaletteCommand[] {
  const text = plain(typed).trim();
  if (!text) {
    const known = new Map(commands.map((one) => [one.id, one]));
    // The list also holds commands of the editor, which are not there in the library, and the other way round
    const recent = recentCommands().flatMap((id) => known.get(id) ?? []).slice(0, MOST_RECENT);
    return [...recent, ...commands.filter((one) => !recent.includes(one))];
  }
  const words = text.split(/\s+/);
  return commands.flatMap((command, at) => {
    const label = plain(command.label), all = [label, plain(command.category), plain(command.shortcut ?? ''), plain(command.words ?? '')].join(' ');
    if (!words.every((word) => all.includes(word))) return [];
    const rank = label.startsWith(text) ? 0 : (' ' + label).includes(' ' + text) ? 1 : words.every((word) => label.includes(word)) ? 2 : words.every((word) => (' ' + all).includes(' ' + word)) ? 3 : 4;
    return [{ command, rank, at }];
  }).sort((a, b) => a.rank - b.rank || a.at - b.at).map(({ command }) => command);
}
