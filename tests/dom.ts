import assert from 'node:assert/strict';
import { afterEach } from 'node:test';
import { Window } from 'happy-dom';
import type { ReactNode } from 'react';

/**
 * A page for tests that use a component like a person does: render it, find a control by its visible name, click it,
 * type into it, press a key. Import this file before any component, because React looks for the page when it loads.
 */
const page = new Window({ url: 'http://127.0.0.1:4321/', width: 1440, height: 900 });
const names = [
  'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement',
  'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLCanvasElement', 'HTMLImageElement', 'SVGElement', 'Event',
  'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'WheelEvent', 'FocusEvent', 'InputEvent', 'CustomEvent', 'MutationObserver',
  'DOMRect', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'Image', 'matchMedia',
] as const;
const scope = globalThis as unknown as Record<string, unknown>;
scope.window = page;
for (const name of names) {
  const value = (page as unknown as Record<string, unknown>)[name];
  const bound = typeof value === 'function' && /^[a-z]/.test(name) ? value.bind(page) : value;
  Object.defineProperty(globalThis, name, { value: bound, configurable: true, writable: true });
}
// Sizes are not laid out here: an observer that reports nothing is enough unless a test replaces it.
class Quiet { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
for (const name of ['ResizeObserver', 'IntersectionObserver']) if (!scope[name]) scope[name] = Quiet;
scope.IS_REACT_ACT_ENVIRONMENT = true;
// React hands an error of an event handler to the page and goes on; here it has to fail the test.
const faults: unknown[] = [];
scope.reportError = (error: unknown) => { faults.push(error); };

const react = await import('react');
/** Runs work and lets the page draw what it changed. */
export async function act(work: () => Promise<void> | void) {
  await react.act(async () => { await work(); });
  if (faults.length) throw faults.splice(0)[0];
}
const { createRoot } = await import('react-dom/client');

type Root = ReturnType<typeof createRoot>;
const open: Array<{ root: Root; box: HTMLElement }> = [];

/** Lets every pending promise and effect finish. */
export const settle = (ms = 0) => act(() => new Promise(done => { setTimeout(done, ms); }));

export async function render(node: ReactNode) {
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  open.push({ root, box });
  await act(() => root.render(node));
  return { box, rerender: (next: ReactNode) => act(() => root.render(next)), close: () => close(root) };
}

async function close(root: Root) {
  const index = open.findIndex(entry => entry.root === root);
  if (index < 0) return;
  const [{ box }] = open.splice(index, 1);
  await act(() => root.unmount());
  box.remove();
}

afterEach(async () => {
  for (const { root } of [...open]) await close(root);
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
});

/** What a screen reader would call the element: its label, its text or its title. */
export function nameOf(element: Element): string {
  const by = element.getAttribute('aria-labelledby');
  const labelled = by && by.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ');
  const field = element.id && document.querySelector(`label[for="${element.id}"]`)?.textContent;
  const text = element.getAttribute('aria-label') || labelled || field || element.textContent?.trim()
    || element.closest('label')?.textContent || element.getAttribute('title') || element.getAttribute('placeholder') || '';
  return text.replace(/\s+/g, ' ').trim();
}

/** The controls a screen reader could only call "button" or "edit": no label, no text, no tooltip */
export function unnamed(): string[] {
  return [...document.querySelectorAll<HTMLElement>('button, input, select, textarea')].filter(control => {
    const label = control.closest('label'), first = label?.querySelector('button, input, select, textarea') === control;
    const own = control.tagName === 'BUTTON' ? control.textContent : '';
    const tied = control.id && document.querySelector(`label[for="${control.id}"]`)?.textContent;
    return ![control.getAttribute('aria-label'), control.title, own, tied, first && label?.textContent, control.getAttribute('placeholder')].some(name => name && name.trim());
  }).map(control => `${control.outerHTML.slice(0, 160)} after "${control.parentElement!.parentElement!.textContent!.slice(0, 50)}"`);
}

const ROLES: Record<string, string> = {
  button: 'button, [role=button]', checkbox: 'input[type=checkbox], [role=checkbox], [role=switch]', radio: 'input[type=radio], [role=radio]',
  tab: '[role=tab]', dialog: '[role=dialog]', menuitem: '[role^=menuitem]', option: 'option, [role=option]', slider: 'input[type=range], [role=slider]',
  field: 'input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select', link: 'a[href]', any: '*',
};

/** All elements of a role whose name fits. A text must fit the whole name, a pattern any part of it. */
export function all(role: keyof typeof ROLES, name?: string | RegExp, within: ParentNode = document): HTMLElement[] {
  return [...within.querySelectorAll<HTMLElement>(ROLES[role])].filter(element =>
    name === undefined || (typeof name === 'string' ? nameOf(element) === name : name.test(nameOf(element))));
}

/** The one element of that role and name; says what is there when it is missing or not alone. */
export function get(role: keyof typeof ROLES, name?: string | RegExp, within: ParentNode = document): HTMLElement {
  const found = all(role, name, within);
  if (found.length === 1) return found[0];
  const there = all(role, undefined, within).map(element => JSON.stringify(nameOf(element).slice(0, 60))).slice(0, 60).join(', ');
  throw new Error(`${found.length} × ${role} ${name ?? ''}; on the page: ${there}`);
}

// A failing comparison prints both values in full, and behind one element hangs the whole page: that once took all the memory of the
// computer. Elements are compared as they are, but printed by their names.
type Compare = (actual: unknown, expected: unknown, message?: string | Error) => void;
const holdsElement = (value: unknown): boolean => value instanceof Node || Array.isArray(value) && value.some(holdsElement);
const sameValue = (a: unknown, b: unknown): boolean => Array.isArray(a) && Array.isArray(b)
  ? a.length === b.length && a.every((value, i) => sameValue(value, b[i])) : Object.is(a, b);
const printable = (value: unknown): unknown => Array.isArray(value) ? value.map(printable)
  : value instanceof Element ? `<${value.tagName.toLowerCase()}> ${nameOf(value).slice(0, 80)}` : value instanceof Node ? value.nodeName : value;
const checks = assert as unknown as Record<string, Compare>;
for (const name of ['equal', 'strictEqual', 'deepEqual', 'deepStrictEqual', 'notEqual', 'notStrictEqual', 'notDeepEqual', 'notDeepStrictEqual']) {
  const real = checks[name];
  checks[name] = (actual, expected, message) => {
    if (!holdsElement(actual) && !holdsElement(expected)) return real(actual, expected, message);
    if (sameValue(actual, expected) !== name.startsWith('not')) return;
    if (message instanceof Error) throw message;
    assert.fail(`${message ? `${message}: ` : ''}${name} of ${JSON.stringify(printable(actual))} and ${JSON.stringify(printable(expected))}`);
  };
}

const fire = (target: EventTarget, event: Event) => act(() => { target.dispatchEvent(event); });

export async function click(element: Element, options: MouseEventInit = {}) {
  const init = { bubbles: true, cancelable: true, button: 0, ...options };
  await fire(element, new PointerEvent('pointerdown', init));
  await fire(element, new MouseEvent('mousedown', init));
  if (element instanceof HTMLElement && !(element as HTMLButtonElement).disabled) await act(() => element.focus());
  await fire(element, new PointerEvent('pointerup', init));
  await fire(element, new MouseEvent('mouseup', init));
  await fire(element, new MouseEvent('click', init));
}

/** A key pressed where the focus is, or on the given element. Returns false when the page took it (preventDefault). */
export async function press(key: string, options: KeyboardEventInit & { on?: Element } = {}) {
  const { on = document.activeElement ?? document.body, ...rest } = options;
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...rest });
  await fire(on, event);
  await fire(on, new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true, ...rest }));
  return !event.defaultPrevented;
}

/** Sets a field the way typing does, so that React hears about it. */
export async function type(element: Element, value: string) {
  const kind = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement : element instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(kind.prototype, 'value')?.set;
  await act(() => {
    (element as HTMLElement).focus();
    set?.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

type Answer = unknown | Response | ((body: unknown, url: URL, signal?: AbortSignal | null) => unknown);

/**
 * Answers the requests of a component. Keys are 'GET /api/x' or '/api/x' without the query; the calls are returned, so
 * that a test can say what was sent. A request nobody expected fails the test at once instead of waiting for a server.
 */
export function serve(routes: Record<string, Answer>) {
  const calls: Array<{ method: string; path: string; query: URLSearchParams; body: unknown }> = [];
  const before = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://127.0.0.1:4321');
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ method, path: url.pathname, query: url.searchParams, body });
    const key = [`${method} ${url.pathname}`, url.pathname].find(name => name in routes);
    if (!key) throw new Error(`Nobody answers ${method} ${url.pathname}`);
    const answer = routes[key];
    const value = typeof answer === 'function' ? await (answer as (body: unknown, url: URL, signal?: AbortSignal | null) => unknown)(body, url, init.signal) : answer;
    return value instanceof Response ? value : Response.json(value);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = before; } };
}
