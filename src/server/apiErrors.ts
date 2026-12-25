import type { Response } from 'express';
import { t } from './i18n';

/** Codes of the system (ENOSPC, EBUSY, …) and of the database */
const codeOf = (err: unknown): string | undefined => {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && /^(E[A-Z0-9]+|ERR_SQLITE_ERROR)$/.test(code) ? code : undefined;
};

/** What the page shows for an error. The system says the most frequent ones in words nobody understands. */
export function errorText(err: unknown): string {
  return plainReason(err) ?? (err instanceof Error ? err.message : String(err));
}

/** The reason in words for a person. Nothing for an error whose own text only helps a programmer. */
export function plainReason(err: unknown): string | undefined {
  const code = codeOf(err), { path, dest } = (err ?? {}) as NodeJS.ErrnoException & { dest?: string };
  const file = path?.endsWith('.tmp') ? dest ?? path : path; // Files are written beside their place first
  const text = code === 'ENOSPC' ? t('There is no space left on the disk.') :
    code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' ? t('Another program uses this file, or it may not be changed.') : '';
  if (text) return file ? `${text} (${file})` : text;
  return err instanceof Error && 'status' in err ? err.message : undefined;
}

/** Answers with an error. Our own classes carry the status of their answer. Any other error is written to the log, and what
 * no request can cause, a failure of the system or a mistake in the program, is a 500 whatever the route expects. */
export function sendError(res: Response, err: unknown, fallbackStatus = 500): void {
  const own = Number((err as { status?: unknown } | undefined)?.status), known = Number.isInteger(own) && own >= 400 && own < 600;
  const status = known ? own : codeOf(err) || err instanceof TypeError || err instanceof RangeError ? 500 : fallbackStatus;
  if (!known || status >= 500) console.error('[Soldat Map Studio] API error:', err);
  res.status(status).json({ error: errorText(err) });
}

const logged = new Set<string>();
/** Writes a failure to the log that comes back with every look at a page: each message once. */
export function logOnce(where: string, err: unknown): void {
  const message = `[Soldat Map Studio] ${where}: ${err instanceof Error ? err.message : String(err)}`;
  if (logged.has(message)) return;
  logged.add(message);
  console.error(`[Soldat Map Studio] ${where}:`, err);
}
