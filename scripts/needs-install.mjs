// Exit code 1 when the libraries in node_modules are missing or not those package-lock.json names, so the launchers
// install them after an update as well. npm notes what it installed in node_modules/.package-lock.json.
import fs from 'fs';

function packages(file) {
  try { return Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')).packages).filter(([place]) => place); } catch { return []; }
}
const installed = new Map(packages('node_modules/.package-lock.json'));
// The download for Windows comes without the tools that build the interface.
const withTools = [...installed.values()].some((entry) => entry.dev);
const wanted = packages('package-lock.json').filter(([, entry]) => withTools || !entry.dev);
const fits = ([place, { version, optional, devOptional }]) => {
  const there = installed.get(place);
  // An optional library may belong to another system
  return there ? there.version === version : !!(optional || devOptional);
};
process.exit(installed.size && wanted.every(fits) ? 0 : 1);
