/** Names of map files with a random ending, and the name a map gets when it stays while its copy goes. */

/** So many characters of a map name the game servers take. */
export const LONGEST_SERVER_NAME = 16;

/** Whether a name ends in a piece of a checksum, as the clean archive gives it: an underscore and 5 or 8 hexadecimal digits,
 * or 4 with a letter and a digit. `arena_2010` and `ctf_dust_2004` are names. */
export const hasRandomEnding = (name: string): boolean =>
  /_(?:[0-9a-f]{8}|[0-9a-f]{5}|(?=\d*[a-f])(?=[a-f]*\d)[0-9a-f]{4})$/i.test(name);

/** The name chosen in advance for the map that stays, when it has a random ending: its first name if that is free (`first`) and
 * not too long for the servers, otherwise the normal name of a map that goes. */
export const nameInAdvance = (stays: string, go: readonly string[], first?: string): string =>
  !hasRandomEnding(stays) ? stays : first && first.length <= LONGEST_SERVER_NAME ? first : go.find((name) => !hasRandomEnding(name)) ?? stays;

/** The same for many maps at once: no two of them get the same first name */
export function namesInAdvance(maps: ReadonlyArray<{ name: string; go: readonly string[]; firstName?: string }>): string[] {
  const given = new Set<string>();
  return maps.map(({ name, go, firstName }) => {
    const first = given.has(firstName?.toLowerCase() ?? '') ? undefined : firstName, chosen = nameInAdvance(name, go, first);
    if (chosen === first) given.add(first.toLowerCase());
    return chosen;
  });
}
