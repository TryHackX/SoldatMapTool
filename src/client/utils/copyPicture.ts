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
    throw new Error(t('this_browser_cannot_copy_pictures_save'));
  }
  const png = drawing.then(({ picture }) => picture);
  // A clipboard that refuses at once never looks at the picture, and nobody else would hear of its failure
  png.catch(() => {});
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch {
    // When the drawing itself failed, its reason says more than that of the clipboard
    await drawing;
    throw new Error(t('the_browser_did_not_let_the_picture'));
  }
  const { width, height, smaller } = await drawing;
  return smaller
    ? t('copied_but_made_smaller_to_w_h_px_so', { w: width, h: height })
    : t('copied_w_h_px_paste_it_wherever_you_like', { w: width, h: height });
}
