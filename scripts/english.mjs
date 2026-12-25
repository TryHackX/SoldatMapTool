// The program has no words without the English texts. Files of them that are gone or cannot be read, for example after a
// change by hand, are put back from the copy in the built interface before the program starts. The copy of another version
// would lack texts of this one.
import fs from 'fs';
import path from 'path';

const reads = (file) => { try { return typeof JSON.parse(fs.readFileSync(file, 'utf8')) === 'object'; } catch { return false; } };
const versionOf = (file, read) => { try { return read(fs.readFileSync(file, 'utf8')); } catch { return undefined; } };
const sameVersion = () => versionOf('package.json', (text) => JSON.parse(text).version) === versionOf(path.join('dist', 'client', 'version.txt'), (text) => text.trim());
for (const name of ['en.json', 'earlier-keys.json']) {
  const file = path.join('languages', name), copy = path.join('dist', 'client', 'languages', name);
  if (reads(file)) continue;
  if (!reads(copy) || !sameVersion()) { console.error(`${file} is missing or damaged, and there is no copy of it from this version. Unpack the program again.`); process.exit(1); }
  const damaged = fs.existsSync(file) && `${file}.broken-${Date.now()}`;
  if (damaged) fs.renameSync(file, damaged);
  fs.copyFileSync(copy, file);
  console.log(`${file} could not be read and was put back.${damaged ? ` The damaged file is ${damaged}` : ''}`);
}
