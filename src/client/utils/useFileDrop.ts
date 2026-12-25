import { useEffect, useRef, useState } from 'react';

const holdsFiles = (event: DragEvent) => !!event.dataTransfer && [...event.dataTransfer.types].includes('Files');

/**
 * Files that are dropped anywhere on the page. Answers whether some are held over it now. While `wanted` says no they are
 * refused, because the browser would open such a file in the place of the program, and with it lose what is not saved.
 */
export function useFileDrop(wanted: () => boolean, onFiles: (files: File[]) => void): boolean {
  const [over, setOver] = useState(false);
  const latest = useRef({ wanted, onFiles });
  latest.current = { wanted, onFiles };
  useEffect(() => {
    const over = (event: DragEvent) => {
      // A field for a file takes it by itself
      if (!holdsFiles(event) || (event.target as Element | null)?.closest?.('input[type="file"]')) return;
      event.preventDefault();
      const taken = latest.current.wanted();
      event.dataTransfer!.dropEffect = taken ? 'copy' : 'none';
      setOver(taken);
    };
    const leave = (event: DragEvent) => { if (!event.relatedTarget) setOver(false); };
    const drop = (event: DragEvent) => {
      setOver(false);
      if (!holdsFiles(event) || (event.target as Element | null)?.closest?.('input[type="file"]')) return;
      event.preventDefault();
      const files = [...event.dataTransfer!.files];
      if (files.length && latest.current.wanted()) latest.current.onFiles(files);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);
  return over;
}
