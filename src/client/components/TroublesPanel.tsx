import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, ChevronRight, CircleHelp, Copy, MonitorCheck, RefreshCw, RotateCcw } from 'lucide-react';
import type { ComputerResponse, PythonState, TroublesResponse, WrongNow } from '@shared/apiTypes';
import { APP_VERSION } from '@shared/version';
import { locale, t } from '../i18n';
import { jobRequest } from '../utils/jobRequest';
import { formatBytes } from '../utils/mapCache';
import { troubleText, wrongText } from '../utils/troubleText';

const button = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium cursor-pointer disabled:opacity-40';
const heading = 'flex items-center gap-1.5 font-semibold text-zinc-200';
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const timeOf = (at: number) => new Date(at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'medium' });

/** The name of the graphics card when this browser can draw maps with it; nothing when it cannot */
export function webglCard(): string | undefined {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return undefined;
  const names = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /ANGLE \([^,]+, ([^,(]+)/.exec(name)?.[1].replace(/ Direct3D.*/, '').trim() || name || 'WebGL2';
}

const pythonText = ({ state, python, torch }: PythonState): string =>
  state === 'ready' ? t('python_python_with_pytorch_torch_the_map', { python: python ?? '', torch: torch ?? '' })
    : state === 'no-python' ? t('python_was_not_found_the_map_ai')
      : state === 'no-torch' ? t('python_python_is_there_but_without', { python: python ?? '' })
        : t('python_did_not_answer_check_again');
const cardText = ({ state, card }: PythonState): string =>
  card ? t('name_with_size_the_map_ai_draws_with_it', { name: card.name, size: formatBytes(card.bytes) })
    : state === 'ready' ? t('pytorch_finds_no_graphics_card_it_can_2')
      : t('only_with_pytorch_can_the_program_tell');

function Works({ ok, name, children }: { ok: boolean | undefined; name: string; children: ReactNode }) {
  const Icon = ok ? CheckCircle2 : ok === false ? AlertTriangle : CircleHelp;
  return (
    <li className="flex items-start gap-2">
      <Icon role="img" aria-label={ok ? t('works') : ok === false ? t('does_not_work') : t('not_known')} className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${ok ? 'text-emerald-400' : ok === false ? 'text-amber-400' : 'text-zinc-500'}`} />
      <span className="min-w-0 break-words"><strong className="text-zinc-200">{name}</strong> · {children}</span>
    </li>
  );
}

/** Settings → Problems: what is wrong now, what works on this computer and the last messages of the program. */
export function TroublesPanel({ onRestart, onShowMaps }: {
  /** Only when the program can start itself again */
  onRestart?: () => void;
  /** Shows the maps that do not load in the list */
  onShowMaps: () => void;
}) {
  const [found, setFound] = useState<TroublesResponse>();
  const [computer, setComputer] = useState<ComputerResponse>();
  const [webgl] = useState(webglCard);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const load = () => jobRequest<TroublesResponse>('/api/system/troubles').then((next) => { setFound(next); setError(''); }, (err) => setError(messageOf(err)));
  const check = (again: boolean) => {
    setChecking(true);
    jobRequest<ComputerResponse>('/api/system/computer' + (again ? '?again=1' : '')).then(setComputer, (err) => setError(messageOf(err))).finally(() => setChecking(false));
  };
  useEffect(() => { void load(); check(false); }, []);

  const works: Array<[name: string, ok: boolean | undefined, text: string]> = [
    [t('soldat_folder'), computer?.game.found, !computer ? t('checking') : computer.game.found ? computer.game.path : t('not_found_path', { path: computer.game.path })],
    [t('pictures_of_the_maps'), !!webgl, webgl ? t('this_browser_draws_them_with_name', { name: webgl }) : t('this_browser_cannot_draw_maps_webgl2')],
    ['Python', computer && computer.python.state !== 'unknown' ? computer.python.state === 'ready' : undefined, computer ? pythonText(computer.python) : t('checking')],
    [t('graphics_card_for_the_map_ai'), computer?.python.state === 'ready' ? !!computer.python.card : undefined, computer ? cardText(computer.python) : t('checking')],
  ];
  const helps = (wrong: WrongNow) => wrong.kind === 'maps' ? <button type="button" className={button} onClick={onShowMaps}>{t('show_these_maps')}</button>
    : wrong.kind === 'training' ? <a href="/admin" target="_blank" rel="noopener" className={button}>{t('open_the_ai_training')} ↗</a> : null;
  const copyAll = async () => {
    const lines = [`Soldat Map Studio ${APP_VERSION} · ${timeOf(Date.now())}`, '', ...found!.now.map(wrongText), '', ...works.map(([name, , text]) => `${name}: ${text}`), '',
      ...found!.log.map((one) => `${timeOf(one.at)}${one.times > 1 ? ` ×${one.times}` : ''} ${troubleText(one)}\n${one.detail}`)];
    try { await navigator.clipboard.writeText(lines.join('\n')); setCopied(true); }
    catch (err) { setError(messageOf(err)); }
  };

  return (
    <div className="space-y-4 text-zinc-300">
      <section aria-label={t('wrong_now')} className="space-y-2">
        <h3 className={heading}><AlertTriangle className="w-4 h-4 text-amber-400" />{t('wrong_now')}</h3>
        {found && !found.now.length && <p className="flex items-center gap-1.5 text-emerald-300"><CheckCircle2 className="w-4 h-4" />{t('nothing_is_wrong')}</p>}
        <ul className="space-y-1.5">
          {found?.now.map((wrong, i) => (
            <li key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-100">
              <span className="min-w-0 flex-1 break-words">{wrongText(wrong)}</span>{helps(wrong)}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={t('what_works_on_this_computer')} className="space-y-2 border-t border-zinc-800 pt-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className={heading}><MonitorCheck className="w-4 h-4 text-emerald-400" />{t('what_works_on_this_computer')}</h3>
          <button type="button" className={button} disabled={checking} onClick={() => check(true)}><RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />{t('check_again')}</button>
        </div>
        <ul className="space-y-1.5">{works.map(([name, ok, text]) => <Works key={name} ok={ok} name={name}>{text}</Works>)}</ul>
      </section>

      <section aria-label={t('last_messages')} className="space-y-2 border-t border-zinc-800 pt-3">
        <h3 className={heading}>{t('last_messages')}</h3>
        <p className="text-[11px] text-zinc-400">{t('what_went_wrong_since_the_program')}</p>
        {found && !found.log.length && <p className="text-zinc-400">{t('no_messages')}</p>}
        <ul className="divide-y divide-zinc-800">
          {found?.log.map((one) => (
            <li key={one.detail}>
              <details className="group py-1.5">
                <summary className="flex cursor-pointer list-none items-start gap-2">
                  <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500 group-open:rotate-90" />
                  <span className="shrink-0 tabular-nums text-zinc-500">{timeOf(one.at)}{one.times > 1 && ` ×${one.times}`}</span>
                  <span className={`min-w-0 break-words ${one.level === 'error' ? 'text-red-200' : 'text-zinc-200'}`}>{troubleText(one)}</span>
                </summary>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-950 p-2 font-mono text-[11px] text-zinc-400">{one.detail}</pre>
              </details>
            </li>
          ))}
        </ul>
      </section>

      {error && <p role="alert" className="text-red-300 break-words">{error}</p>}
      <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 pt-3">
        <button type="button" className={button} disabled={!found} onClick={() => void copyAll()}><Copy className="w-3.5 h-3.5" />{t('copy_all')}</button>
        {onRestart && <button type="button" className={button} onClick={onRestart}><RotateCcw className="w-3.5 h-3.5" />{t('restart_the_program')}</button>}
        {copied && <span role="status" className="text-emerald-300">{t('copied_you_can_paste_it_into_a_message')}</span>}
      </div>
    </div>
  );
}
