import fs from 'node:fs';
import path from 'node:path';
import { readMapOverlay, type MapOverlay } from '../shared/mapOverlay';
import { soldatCrc32 } from '../shared/pmsParser';
import { logOnce } from './apiErrors';
import { writeFileAtomic } from './safeFileWriter';

const NAME = /^([0-9a-f]+-\d+)-(.+)\.json$/;
const printOf = (bytes: Uint8Array) => `${(soldatCrc32(bytes) >>> 0).toString(16)}-${bytes.byteLength}`;

/** The overlays of maps that were saved as a .pms, in `data/editor-overlays`. That file cannot hold one, so it waits here until the very
 * same file is opened in the editor again: `CRC-SIZE-DOCUMENT.json`, one for each document of the editor, and the newest of them all. */
export class KeptOverlays {
  constructor(private readonly folder: string, private readonly most = 50) {}

  private files(): Array<{ file: string; print: string; document: string }> {
    let names: string[] = [];
    try { names = fs.readdirSync(this.folder); } catch { /* Nothing kept yet */ }
    return names.flatMap((name) => {
      const [, print, document] = NAME.exec(name) ?? [];
      return print ? [{ file: path.join(this.folder, name), print, document }] : [];
    });
  }

  private read(kept: { file: string } | undefined): MapOverlay | undefined {
    try { return kept && readMapOverlay(JSON.parse(fs.readFileSync(kept.file, 'utf8'))); } catch { return undefined; }
  }

  /** What lies over a map that was just saved. Without one, what the document or this file had before is forgotten. */
  public keep(bytes: Uint8Array, document: string, overlay: unknown): void {
    const kept = readMapOverlay(overlay), print = printOf(bytes), target = path.join(this.folder, `${print}-${document}.json`);
    // The map is on the disk already, and it is worth more than what lies over it
    try {
      for (const old of this.files()) if (old.print === print || old.document === document) fs.rmSync(old.file, { force: true });
      if (!kept) return;
      fs.mkdirSync(this.folder, { recursive: true });
      writeFileAtomic(target, Buffer.from(JSON.stringify(kept)));
      const others = this.files().filter(({ file }) => file !== target).map(({ file }) => ({ file, at: fs.statSync(file).mtimeMs }));
      for (const { file } of others.sort((a, b) => b.at - a.at).slice(this.most - 1)) fs.rmSync(file, { force: true });
    } catch (err) { logOnce('The overlay of a saved map could not be kept', err); }
  }

  /** The document put another state of its map into the file: its overlay goes with it. */
  public follow(bytes: Uint8Array, document: string): void {
    const overlay = this.read(this.files().find((kept) => kept.document === document));
    if (overlay) this.keep(bytes, document, overlay);
  }

  public of(bytes: Uint8Array): MapOverlay | undefined {
    const print = printOf(bytes);
    return this.read(this.files().find((kept) => kept.print === print));
  }
}
