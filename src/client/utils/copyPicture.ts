import { t } from '../i18n';

export interface CopiedPicture {
  /** A PNG, the only kind of picture a clipboard takes */
  picture: Blob;
  width: number;
  height: number;
  /** It was made smaller, because it would not fit */
  smaller: boolean;
}

/**
 * Puts a picture on the clipboard and says so in a sentence. It may still be drawn when this is called: a browser allows
 * copying only right after a click, not after the seconds a large map takes.
 */
export async function copyPicture(drawing: Promise<CopiedPicture>): Promise<string> {
  drawing.catch(() => {});
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error(t('This browser cannot copy pictures. Save the picture to a file instead.'));
  }
  const png = drawing.then(({ picture }) => picture);
  // A clipboard that refuses at once never looks at the picture, and nobody else would hear of its failure
  png.catch(() => {});
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch {
    // When the drawing itself failed, its reason says more than that of the clipboard
    await drawing;
    throw new Error(t('The browser did not let the picture be copied. Click the page and try again.'));
  }
  const { width, height, smaller } = await drawing;
  return smaller
    ? t('Copied, but made smaller to {w} × {h} px so that it fits into other programs.', { w: width, h: height })
    : t('Copied ({w} × {h} px). Paste it wherever you like.', { w: width, h: height });
}
