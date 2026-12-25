/** Asks the server. An error carries the text of the server and the HTTP status. */
export async function jobRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  const data = await response.json().catch(() => undefined);
  if (!response.ok || data === undefined) {
    throw Object.assign(new Error(typeof data?.error === 'string' ? data.error : `HTTP ${response.status}`), { status: response.status });
  }
  return data;
}

/** The sentence in which the server says what went wrong and what helps. Its other errors are codes, or nothing at all. */
export const sentenceOf = (error: unknown) => error instanceof Error && error.message.endsWith('.') ? error.message : undefined;

export const postJob = <T>(url: string, body: unknown, signal?: AbortSignal) =>
  jobRequest<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });

/** Works through a long list one portion at a time. After a stop the answers that came are kept; `done` says how far it got. */
export async function inPortions<Item, Answer>(
  items: Item[], size: number, ask: (portion: Item[]) => Promise<Answer>, onProgress: (done: number, total: number) => void, signal: AbortSignal
): Promise<{ answers: Answer[]; done: number }> {
  const answers: Answer[] = [];
  let done = 0;
  onProgress(0, items.length);
  while (done < items.length && !signal.aborted) {
    const portion = items.slice(done, done + size);
    try {
      answers.push(await ask(portion));
    } catch (error) {
      if (signal.aborted) break;
      throw error;
    }
    done += portion.length;
    onProgress(done, items.length);
  }
  return { answers, done };
}
