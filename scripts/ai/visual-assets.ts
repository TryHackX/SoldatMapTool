import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { type DirFileEntry, type SoldatAssetResolver } from '../../src/server/assetResolver';
import { indexedSceneryRoles } from './sceneryRoles';
import { decodeBmpToRgba } from '../../src/server/bmpDecoder';

const side = 64;
const stride = side * side * 4;
const kinds = { 'scenery-gfx': 'scenery', textures: 'texture', 'textures/edges': 'edge' } as const;
export interface VisualAsset {
  kind: typeof kinds[keyof typeof kinds]; name: string; size: number; mtimeMs: number;
  width: number; height: number; footX: number; footY: number; coverage: number; valid: boolean;
  roles?: Array<{ biome: string; role: string }>; edge?: number;
  wrongExtension?: boolean; trailingData?: boolean;
}

function decodeTga(b: Buffer) {
  const width = b.readUInt16LE(12), height = b.readUInt16LE(14);
  const channels = b[16] / 8, start = 18 + b[0];
  if (b[1] !== 0 || b[2] !== 2 || ![3, 4].includes(channels) || width * height > 16777216 ||
    start + width * height * channels > b.length) throw Error('Unsupported or truncated TGA');
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = b[17] & 16 ? width - 1 - x : x, v = b[17] & 32 ? y : height - 1 - y;
    const i = start + channels * (v * width + u), p = (y * width + x) * 4;
    rgba[p] = b[i + 2]; rgba[p+1] = b[i+1]; rgba[p+2] = b[i]; rgba[p+3] = channels === 4 ? b[i+3] : 255;
  }
  return { width, height, rgba };
}

async function decode(asset: VisualAsset, bytes: Buffer) {
  const ext = path.extname(asset.name).toLowerCase().replace(/^\.jpeg$/, '.jpg');
  const type = bytes.toString('ascii', 0, 2) === 'BM' ? '.bmp'
    : bytes.readUInt16BE() === 0xffd8 ? '.jpg' : bytes.readUInt32BE() === 0x89504e47 ? '.png'
    : bytes.toString('ascii', 0, 3) === 'GIF' ? '.gif' : undefined;
  if (type && type !== ext) asset.wrongExtension = true;
  if (type === '.bmp') return decodeBmpToRgba(bytes);
  if (!type && ext === '.tga') return decodeTga(bytes);
  if (type === '.gif') {
    // Some historical downloads have HTML appended after the GIF trailer.
    // Decode the original frame without passing any trailing text to libvips.
    const end = bytes.indexOf(Buffer.from([0, 59, 60, 47, 110, 111, 115, 99, 114, 105, 112, 116, 62]));
    if (end > 0) { bytes = bytes.subarray(0, end + 2); asset.trailingData = true; }
  }
  const { data: rgba, info } = await sharp(bytes, { pages: 1, limitInputPixels: 33554432 })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { rgba, width: info.width, height: info.height };
}

async function thumbnail(file: DirFileEntry, asset: VisualAsset, semanticSize: number) {
  if (!file.size || file.size > 64 * 1024 * 1024) throw Error('Empty or oversized file');
  const bytes = await fs.promises.readFile(file.fullPath);
  if (bytes.length !== file.size) throw Error('File changed during scan');
  const digest = createHash('sha256').update(bytes).digest('base64');
  const { width, height, rgba } = await decode(asset, bytes);
  if (!width || !height || rgba.length !== width * height * 4) throw Error('Invalid image dimensions');
  let alpha = 0, bottom = 0, visible = 0, sum = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    // OpenSoldat removes only opaque pure green.
    if (rgba[i] === 0 && rgba[i+1] === 255 && !rgba[i+2] && rgba[i+3] === 255) rgba[i+3] = 0;
    alpha += rgba[i+3];
    if (rgba[i+3] >= 32) bottom = i + 4;
  }
  bottom = Math.ceil(bottom / (4 * width));
  for (let y = bottom - 1; y >= Math.max(0, bottom - Math.max(2, height * 0.07)); y--) {
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a >= 32) { sum += a * (x + 0.5); visible += a; }
    }
  }
  const pixels = await sharp(rgba, { raw: { width, height, channels: 4 } }).resize(side, side,
    { fit: asset.kind === 'scenery' ? 'contain' : 'fill', background: '#00000000' }).raw().toBuffer();
  if (pixels.length !== stride) throw Error('Invalid RGBA thumbnail');
  Object.assign(asset, { width, height, footX: visible ? sum / (visible * width) : 0.5,
    footY: bottom ? bottom / height : 1, coverage: alpha / (width * height * 255), valid: true });
  // Decode the original once. Never enlarge the autoencoder's 64px image for
  // vision-language inference: small lettering and anchors would disappear.
  const detail = semanticSize ? await sharp(rgba, { raw: { width, height, channels: 4 } })
    .resize(semanticSize, semanticSize, { fit: asset.kind==='scenery'?'contain':'fill',
      background:'#00000000' }).raw().toBuffer() : undefined;
  return { pixels, digest, detail };
}

export async function visualAssets(dir: string, resolver: SoldatAssetResolver, progress?: (done: number, total: number) => void) {
  await fs.promises.mkdir(dir, { recursive: true });
  const categories = Object.keys(kinds) as Array<keyof typeof kinds>;
  // Another program may leave a text or a log beside the pictures: it must not make all of them new.
  const rows = categories.flatMap(category => resolver.listCategoryEntries(category).filter(file => /\.(png|bmp|jpe?g|gif|tga)$/i.test(file.diskName))
    .sort((a, b) => a.diskName < b.diskName ? -1 : a.diskName > b.diskName ? 1 : 0)
    .map(file => ({ file, kind: kinds[category] })));
  const byPath = new Map(rows.map(({ file }, i) => [file.fullPath, i]));
  const useVision=fs.existsSync(path.resolve(dir,'../siglip/model.safetensors'));
  const detailStride=224*224*4;
  const detailFile=path.join(dir,'images-224.bin');
  try {
    const assets: VisualAsset[] = JSON.parse(fs.readFileSync(path.join(dir, 'assets.json'), 'utf8'));
    if (assets.length === rows.length && fs.statSync(path.join(dir, 'images.bin')).size === rows.length * stride &&
      (!useVision || (fs.statSync(detailFile).size===rows.length*detailStride &&
        fs.readFileSync(detailFile+'.sha256','utf8')===createHash('sha256').update(JSON.stringify(assets)).digest('hex'))) &&
      rows.every(({ file, kind }, i) => assets[i].kind === kind && assets[i].name === file.diskName &&
        assets[i].size === file.size && assets[i].mtimeMs === file.mtimeMs)) {
      progress?.(rows.length, rows.length);
      console.log('Reusing visual assets', assets.length);
      return { assets, byPath };
    }
  } catch { /* Initial run or incomplete image data. */ }
  const roles = indexedSceneryRoles(rows.filter(r => r.kind === 'scenery').map(r => r.file));
  const assets: VisualAsset[] = rows.map(({ file, kind }) => ({
    name: file.diskName, size: file.size, mtimeMs: file.mtimeMs ?? 0, kind,
    width: 0, height: 0, footX: 0.5, footY: 1, coverage: 0, valid: false,
  }));
  const digests = new Map<string, number[]>();
  const failures: string[] = [];
  const large=useVision?fs.openSync(detailFile+'.tmp','w'):undefined;
  const out = fs.openSync(path.join(dir, 'images.bin.tmp'), 'w');
  try {
    for (let i = 0; i < rows.length; i += 8) {
      const block = Buffer.alloc(stride * Math.min(rows.length - i, 8));
      const details=useVision?Buffer.alloc(detailStride*Math.min(rows.length-i,8)):undefined;
      await Promise.all(rows.slice(i, i + 8).map(async ({ file, kind }, j) => {
        const asset = assets[i + j];
        try {
          const { pixels, digest, detail } = await thumbnail(file, asset, useVision?224:0);
          pixels.copy(block, j * stride);
          if(details && detail)detail.copy(details,j*detailStride);
          if (kind === 'scenery') {
            const group = digests.get(digest) ?? [];
            group.push(i + j);
            digests.set(digest, group);
          }
        } catch (e) {
          asset.valid=false;
          failures.push([kind, file.diskName, e instanceof Error ? e.message : 'unreadable'].join('\t'));
        }
      }));
      fs.writeSync(out, block);
      if(large!==undefined && details)fs.writeSync(large,details);
      if (i % 256 === 0) progress?.(i, rows.length);
    }
  } finally { fs.closeSync(out); if(large!==undefined)fs.closeSync(large); }
  for (const group of digests.values()) {
    const known = new Map<string, { biome: string; role: string }>();
    for (const i of group.sort((a, b) => a - b)) {
      const key = assets[i].name.replace(/\.[^.]*$/, '').toLowerCase();
      for (const item of roles.get(key) ?? []) known.set(item.biome + '/' + item.role, item);
    }
    if (known.size) for (const i of group) assets[i].roles = [...known.values()];
  }
  for (const asset of assets) if (asset.kind === 'texture') {
    const edge = resolver.findBestRenderFile('textures/edges', asset.name);
    if (!edge || path.parse(edge.diskName).name.toLowerCase() !== path.parse(asset.name).name.toLowerCase()) continue;
    const id = byPath.get(edge.fullPath);
    if (id !== undefined && assets[id].valid) asset.edge = id;
  }
  fs.renameSync(path.join(dir, 'images.bin.tmp'), path.join(dir, 'images.bin'));
  if(useVision) {
    fs.renameSync(detailFile+'.tmp',detailFile);
    fs.writeFileSync(detailFile+'.sha256',createHash('sha256').update(JSON.stringify(assets)).digest('hex'));
  }
  fs.writeFileSync(path.join(dir, 'assets.json'), JSON.stringify(assets));
  fs.writeFileSync(path.join(dir, 'images-failed.log'), failures.join('\n'));
  progress?.(rows.length, rows.length);
  console.log('Visual assets', assets.length, 'failed', failures.length, 'labelled', assets.filter(a => a.roles).length);
  return { assets, byPath };
}
