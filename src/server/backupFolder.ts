import fs from 'node:fs';
import path from 'node:path';
import { t } from './i18n';
import { flushFile } from './safeFileWriter';

/** New folder under `parent` named after the local time, after its label when it has one; numbered when the name is taken */
export function createStampedDir(parent: string, label?: string): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString();
  const name = (label ? `${label}-` : '') + local.slice(0, 19).replace(/[:T]/g, '-');
  let dir = path.join(parent, name);
  for (let n = 2; fs.existsSync(dir); n++) dir = path.join(parent, `${name}_${n}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export interface BackedUpFile { from: string; to: string }

const listText = (files: readonly BackedUpFile[], heading: readonly string[] = []) =>
  [...heading.map((line) => `# ${line}`), ...files.map(({ from, to }) => `${from}\t${to}`), ''].join('\r\n');
const movedHeading = () =>
  [t('Files Soldat Map Studio moved or replaced. To restore a file, copy it back to its original path.'), t('original_path<TAB>copy')];

/** Adds a file to the list in a backup folder that says where every file in it came from */
export function listInBackup(dir: string, from: string, copy: string): void {
  const list = path.join(dir, t('RESTORE.txt'));
  fs.appendFileSync(list, listText([{ from, to: copy }], fs.existsSync(list) ? [] : movedHeading()), 'utf-8');
}

/** Writes the whole list of a backup folder. It is certainly on the disk when this returns, so the files can be moved. */
export function writeBackupList(dir: string, files: readonly BackedUpFile[], heading = movedHeading()): void {
  const list = path.join(dir, t('RESTORE.txt'));
  fs.writeFileSync(list + '.tmp', listText(files, heading), { encoding: 'utf-8', flush: true });
  fs.renameSync(list + '.tmp', list);
}

/** A copy on another drive that is certainly written, not only in the memory of the system */
export async function copyToDisk(from: string, to: string): Promise<void> {
  await fs.promises.copyFile(from, to);
  const { size, mode } = await fs.promises.stat(from);
  // Windows flushes only a file that is open for writing, and the copy of a read-only file is read-only too
  await fs.promises.chmod(to, mode | 0o200);
  const copy = await fs.promises.open(to, 'r+');
  try {
    if ((await copy.stat()).size !== size) throw new Error(t('the copy has a different size than the original'));
    await copy.sync();
  } finally {
    await copy.close();
  }
  await fs.promises.chmod(to, mode);
}

/**
 * Copies files into `data/backups/<timestamp>/` right before they are overwritten or deleted.
 * One instance = one user operation, so all files touched together land in the same folder.
 */
export class BackupSession {
  private dir: string | null = null;

  constructor(private readonly backupsRoot: string) {}

  public preserve(filePath: string): string | undefined {
    if (!fs.existsSync(filePath)) return;
    this.dir ??= createStampedDir(this.backupsRoot);
    let target = path.join(this.dir, path.basename(filePath));
    for (let n = 2; fs.existsSync(target); n++) {
      const ext = path.extname(filePath);
      target = path.join(this.dir, `${path.basename(filePath, ext)}_${n}${ext}`);
    }
    fs.copyFileSync(filePath, target);
    flushFile(target);
    listInBackup(this.dir, filePath, target);
    return target;
  }

  public get directory(): string | null {
    return this.dir;
  }
}
