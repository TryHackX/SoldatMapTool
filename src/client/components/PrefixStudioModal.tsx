import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SubprefixCountItem } from '@shared/apiTypes';
import {
  BUILTIN_MODE_GROUPS,
  type BuiltinPrefixOverrides,
  createMapClassifier,
  CustomPrefixRule,
  isUsableRulePattern,
  MAX_CUSTOM_RULES,
  normalizePrefixToken,
  readBuiltinPrefixOverrides,
  sanitizeCustomRules,
} from '@shared/prefixUtils';
import { useModalDismiss } from '../utils/useModalDismiss';
import { BuiltinPrefixEditor } from './BuiltinPrefixEditor';
import { UnsavedQuestion } from './UnsavedQuestion';
import { t, tr, tText } from '../i18n';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  Eye,
  Plus,
  Tags,
  Trash2,
  Upload,
  X,
} from 'lucide-react';

interface PrefixStudioModalProps {
  open: boolean;
  onClose: () => void;
  customRules: CustomPrefixRule[];
  builtinPrefixOverrides: BuiltinPrefixOverrides;
  discoveredSubprefixes: SubprefixCountItem[];
  /** Shows only the maps of a series in the library */
  onShowSeries: (subprefix: string) => void;
  onSaveRules: (rules: CustomPrefixRule[], overrides: BuiltinPrefixOverrides) => Promise<void>;
}

const PRESET_COLORS = [
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#eab308',
  '#84cc16',
  '#10b981',
  '#06b6d4',
  '#3b82f6',
  '#6366f1',
  '#8b5cf6',
  '#a855f7',
  '#ec4899',
  '#f43f5e',
  '#94a3b8',
];

/** The rule in the form; `id` is set while a rule of the list is edited. */
type RuleForm = { id: string | null; name: string; prefixes: string; pattern: string; groupId: string; color: string };
const EMPTY_FORM: RuleForm = { id: null, name: '', prefixes: '', pattern: '', groupId: '', color: '#a855f7' };
const seriesForm = (prefix: string): RuleForm => ({
  ...EMPTY_FORM,
  name: t('Series {tag}', { tag: prefix.replace(/_+$/, '').toUpperCase() }),
  prefixes: prefix,
});
const sameContent = (a: object, b: object) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

export const PrefixStudioModal: React.FC<PrefixStudioModalProps> = ({
  open,
  onClose,
  customRules,
  builtinPrefixOverrides,
  discoveredSubprefixes,
  onShowSeries,
  onSaveRules,
}) => {
  const [rules, setRules] = useState<CustomPrefixRule[]>(customRules);
  const [overrides, setOverrides] = useState(builtinPrefixOverrides);
  const [form, setForm] = useState(EMPTY_FORM);
  // The form as the window filled it: what differs from it was typed
  const [filledForm, setFilledForm] = useState(EMPTY_FORM);
  const [ownOpen, setOwnOpen] = useState(false);
  const [askClose, setAskClose] = useState(false);
  const fillForm = (next: RuleForm) => {
    setForm(next);
    setFilledForm(next);
  };
  const editForm = (patch: Partial<RuleForm>) => setForm((prev) => ({ ...prev, ...patch }));

  const [seriesQuery, setSeriesQuery] = useState('');
  const ownRef = useRef<HTMLDetailsElement>(null);

  // Live classifier tester
  const [testMapName, setTestMapName] = useState('ctf_cs_assault');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Initialize only on the opening transition: a background meta refresh (new customRules array identity)
  // must never wipe what the user is typing.
  const initializedForOpenRef = useRef(false);
  useEffect(() => {
    if (!open) {
      initializedForOpenRef.current = false;
      return;
    }
    if (initializedForOpenRef.current) return;
    initializedForOpenRef.current = true;
    setRules(customRules);
    setOverrides(builtinPrefixOverrides);
    setError(null);
    setAskClose(false);
    setOwnOpen(customRules.length > 0);
    fillForm(EMPTY_FORM);
  }, [open, customRules, builtinPrefixOverrides]);

  const liveClassifier = useMemo(() => createMapClassifier(rules, overrides), [rules, overrides]);
  const liveTestResult = useMemo(
    () => (testMapName.trim() ? liveClassifier.classify(testMapName.trim()) : null),
    [liveClassifier, testMapName]
  );

  const changed = !sameContent(rules, customRules) || !sameContent(overrides, builtinPrefixOverrides) || !sameContent(form, filledForm);
  const requestClose = () => (changed ? setAskClose(true) : onClose());
  const backdropProps = useModalDismiss(open, requestClose, saving);

  if (!open) return null;

  const series = discoveredSubprefixes.filter((s) => s.subprefix.toLowerCase().includes(seriesQuery.trim().toLowerCase()));
  const useSeries = (subprefix: string) => {
    setForm(seriesForm(subprefix));
    setTestMapName(`${subprefix}map`);
    setOwnOpen(true);
    ownRef.current?.scrollIntoView({ block: 'start' });
  };

  const startEditRule = (rule: CustomPrefixRule) =>
    fillForm({
      id: rule.id,
      name: rule.name,
      prefixes: rule.prefixes.join(', '),
      pattern: rule.pattern || '',
      groupId: rule.targetGroupId || '',
      color: rule.badgeColor || EMPTY_FORM.color,
    });

  /** Puts the rule of the form into the list and returns the new list, or null when the form is not complete. */
  const handleUpsertRule = (): CustomPrefixRule[] | null => {
    const refuse = (message: string) => {
      setError(message);
      setOwnOpen(true);
      return null;
    };
    setError(null);
    const parsedPrefixes = form.prefixes
      .split(/[,;\s]+/)
      .map((s) => normalizePrefixToken(s))
      .filter(Boolean);

    const trimmedName = form.name.trim();
    const trimmedPattern = form.pattern.trim();

    if (!trimmedName) {
      return refuse(t('Enter a name for the rule or custom category (e.g. "NS Clan Maps" or "RSCS Extra").'));
    }
    if (parsedPrefixes.length === 0 && !trimmedPattern) {
      return refuse(t('Enter at least one prefix (e.g. ctf_ns_) or a wildcard/regex pattern (e.g. *_fix).'));
    }
    // Saving drops what the classifier cannot use, so a typo is caught here instead of losing the rule on disk
    if (trimmedPattern && !isUsableRulePattern(trimmedPattern)) {
      return refuse(t('The pattern is not a valid wildcard or regular expression (at most 200 characters).'));
    }
    if (!form.id && rules.length >= MAX_CUSTOM_RULES) {
      return refuse(t('At most {max} rules are allowed. Remove a rule before adding another.', { max: MAX_CUSTOM_RULES }));
    }

    const content = {
      name: trimmedName,
      prefixes: parsedPrefixes,
      pattern: trimmedPattern || undefined,
      badgeColor: form.color,
      targetGroupId: form.groupId || undefined,
    };
    const next: CustomPrefixRule[] = form.id
      ? rules.map((r) => (r.id === form.id ? { ...r, ...content } : r))
      : [
          {
            id: `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            ...content,
            priority: rules.reduce((m, r) => Math.max(m, r.priority || 0), 10) + 10,
            enabled: true,
          },
          ...rules,
        ];
    setRules(next);
    fillForm(EMPTY_FORM);
    return next;
  };

  const deleteRule = (id: string) => {
    setRules((prev) => prev.filter((r) => r.id !== id));
    if (form.id === id) fillForm(EMPTY_FORM);
  };

  const moveRule = (index: number, dir: -1 | 1) => {
    const nextIdx = index + dir;
    if (nextIdx < 0 || nextIdx >= rules.length) return;
    const copy = [...rules];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved);
    // Re-number priorities descending
    const total = copy.length;
    setRules(copy.map((r, idx) => ({ ...r, priority: (total - idx) * 10 })));
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify({customRules:rules, builtinPrefixOverrides:overrides}, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'soldat_custom_prefixes.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '[]'));
        const legacy = Array.isArray(parsed);
        const input = legacy ? parsed : parsed?.customRules;
        if (!Array.isArray(input)) throw new Error(t('The JSON file must contain an array of rules.'));
        const incoming = legacy ? undefined : readBuiltinPrefixOverrides(parsed.builtinPrefixOverrides);
        const valid = sanitizeCustomRules(input);
        if (valid.length === 0 && input.length > 0) {
          throw new Error(t('The file contains no valid rule (a name and a prefix or pattern are required).'));
        }
        setRules(valid);
        // The rule in the form belonged to the list that is replaced: it can only become a new one
        editForm({ id: null });
        if (incoming) setOverrides(incoming);
        setError(
          valid.length < input.length
            ? t('Imported {valid} of {total} rules — invalid entries were skipped.', {
                valid: valid.length,
                total: input.length,
              })
            : null
        );
      } catch (err) {
        setError(err instanceof Error ? t(err.message) : t('Invalid JSON file.'));
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleSaveAll = async () => {
    // A rule still standing in the form is saved with the others
    const typed = form.id || form.name.trim() || form.prefixes.trim() || form.pattern.trim();
    const list = typed ? handleUpsertRule() : rules;
    if (!list) return;
    setAskClose(false);
    setSaving(true);
    setError(null);
    try {
      await onSaveRules(list, overrides);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? t(err.message) : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      {...backdropProps}
      aria-label={t('Map prefixes')}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl w-full max-w-5xl h-[86vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-800 bg-zinc-950/70 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Tags className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="text-base font-bold text-zinc-100">{t('Map prefixes')}</h2>
              <p className="text-[11px] text-zinc-400">
                {t('Which beginnings of map names belong to which mode')}
              </p>
            </div>
          </div>

          <button
            onClick={requestClose}
            aria-label={t('Close the prefix window')}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4 text-xs">
          <BuiltinPrefixEditor saved={builtinPrefixOverrides} overrides={overrides} onChange={setOverrides} />

          <details
            ref={ownRef}
            open={ownOpen}
            onToggle={(e) => setOwnOpen(e.currentTarget.open)}
            className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-950/70"
          >
            <summary className="px-3 py-2 font-semibold text-zinc-100 cursor-pointer">
              {t('Your own rules ({n})', { n: rules.length })}
            </summary>
            <div className="px-3 pb-3 space-y-3">
              <p className="text-zinc-400">
                {t('An own pattern wins over built-in prefixes. Otherwise the longer prefix wins, and of two equal ones yours.')}
              </p>
              <div className="divide-y divide-zinc-800/70 rounded-md border border-zinc-800">
                {rules.length === 0 ? (
                  <div className="p-6 text-center text-zinc-500">
                    {t(
                      'You have no rules of your own. The built-in prefixes work without them; add one for a clan, a league or a series.'
                    )}
                  </div>
                ) : (
                  rules.map((r, idx) => (
                    <div
                      key={r.id}
                      className={`px-3 py-2.5 flex items-center justify-between gap-2 hover:bg-zinc-900/50 ${
                        !r.enabled ? 'opacity-50' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={r.enabled}
                          onChange={(e) =>
                            setRules((prev) =>
                              prev.map((item) =>
                                item.id === r.id ? { ...item, enabled: e.target.checked } : item
                              )
                            )
                          }
                          className="rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                        />
                        <span
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{ backgroundColor: r.badgeColor }}
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-zinc-100 truncate">
                            {r.name}
                            {r.targetGroupId && (
                              <span className="ml-2 text-[10px] font-normal text-zinc-400">
                                {t('→ attached to: {group}', { group: r.targetGroupId.toUpperCase() })}
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-emerald-300/90 truncate">
                            {r.prefixes.length > 0 && r.prefixes.join(', ')}
                            {r.pattern && (
                              <span className="text-amber-300 ml-2">{t('pattern: {pattern}', { pattern: r.pattern })}</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => moveRule(idx, -1)}
                          disabled={idx === 0}
                          className="p-1 rounded hover:bg-zinc-800 text-zinc-400 disabled:opacity-30 cursor-pointer"
                          title={t('Higher priority')}
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveRule(idx, 1)}
                          disabled={idx === rules.length - 1}
                          className="p-1 rounded hover:bg-zinc-800 text-zinc-400 disabled:opacity-30 cursor-pointer"
                          title={t('Lower priority')}
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => startEditRule(r)}
                          className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 cursor-pointer"
                        >
                          {t('Edit')}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteRule(r.id)}
                          className="p-1 rounded hover:bg-red-500/20 text-zinc-500 hover:text-red-400 cursor-pointer"
                          title={t('Delete rule')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <Plus className="w-4 h-4 text-emerald-400" />
                    {form.id ? t('Edit prefix rule') : t('Add custom prefix / category')}
                  </span>
                  {form.id && (
                    <button
                      type="button"
                      onClick={() => fillForm(EMPTY_FORM)}
                      className="text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                    >
                      {t('Cancel editing')}
                    </button>
                  )}
                </div>

                <div>
                  <label htmlFor="prefix-rule-name" className="block text-zinc-300 font-medium mb-1">
                    {t('Category or rule name')}
                  </label>
                  <input
                    id="prefix-rule-name"
                    type="text"
                    value={form.name}
                    onChange={(e) => editForm({ name: e.target.value })}
                    placeholder={t('e.g. SCTFL League, NS Clan Maps, Fixed (_f)')}
                    className="w-full bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 text-zinc-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label htmlFor="prefix-rule-prefixes" className="block text-zinc-300 font-medium mb-1">
                    {t('Prefixes (separated by commas or spaces)')}
                  </label>
                  <input
                    id="prefix-rule-prefixes"
                    type="text"
                    value={form.prefixes}
                    onChange={(e) => editForm({ prefixes: e.target.value })}
                    placeholder={t('e.g. ctf_ns_, sctfl_, ctf_cup_')}
                    className="w-full bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
                  />
                  <div className="text-[10px] text-zinc-500 mt-1">
                    {tr('Longer prefixes (e.g. {long}) automatically take priority over the general {short}.', {
                      long: <code>ctf_ns_</code>,
                      short: <code>ctf_</code>,
                    })}
                  </div>
                </div>

                <div>
                  <label htmlFor="prefix-rule-group" className="block text-zinc-300 font-medium mb-1">
                    {t('Assign to a sidebar group')}
                  </label>
                  <select
                    id="prefix-rule-group"
                    value={form.groupId}
                    onChange={(e) => editForm({ groupId: e.target.value })}
                    className="w-full bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-emerald-500"
                  >
                    <option value="">{t('★ Create a separate custom category in the Modes list')}</option>
                    {BUILTIN_MODE_GROUPS.filter((g) => g.id !== 'other').map((g) => (
                      <option key={g.id} value={g.id}>
                        {t('Attach to existing mode: {name}', { name: tText(g.name) })}
                      </option>
                    ))}
                  </select>
                </div>

                <details open={!!filledForm.pattern}>
                  <summary className="cursor-pointer text-zinc-300">{t('More: pattern and colour')}</summary>
                  <div className="mt-2 space-y-3">
                    <div>
                      <label htmlFor="prefix-rule-pattern" className="block text-zinc-300 font-medium mb-1">
                        {tr('Wildcard or regex pattern {optional}', {
                          optional: <span className="text-zinc-500">{t('(optional)')}</span>,
                        })}
                      </label>
                      <input
                        id="prefix-rule-pattern"
                        type="text"
                        value={form.pattern}
                        onChange={(e) => editForm({ pattern: e.target.value })}
                        placeholder={t('e.g. *_f, *arena* or /^ctf_[0-9]+_/i')}
                        className="w-full bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>

                    <div>
                      <div className="block text-zinc-300 font-medium mb-1">{t('Badge color')}</div>
                      <div role="group" aria-label={t('Badge color')} className="flex items-center gap-1.5 flex-wrap">
                        {PRESET_COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            aria-label={c}
                            aria-pressed={form.color.toLowerCase() === c.toLowerCase()}
                            onClick={() => editForm({ color: c })}
                            className={`w-5 h-5 rounded-full border transition-transform cursor-pointer ${
                              form.color.toLowerCase() === c.toLowerCase()
                                ? 'scale-125 border-white ring-2 ring-white/40'
                                : 'border-zinc-700 hover:scale-110'
                            }`}
                            style={{ backgroundColor: c }}
                          />
                        ))}
                        <input
                          type="color"
                          value={form.color}
                          onChange={(e) => editForm({ color: e.target.value })}
                          className="w-6 h-6 bg-transparent border-0 cursor-pointer ml-1"
                          title={t('Pick any HEX color')}
                        />
                      </div>
                    </div>
                  </div>
                </details>

                <button
                  type="button"
                  onClick={handleUpsertRule}
                  className="w-full py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  {form.id ? t('Update the rule in the list') : t('Add the rule to the list')}
                </button>
              </div>
            </div>
          </details>

          {discoveredSubprefixes.length > 0 && (
            <details className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-950/70">
              <summary className="px-3 py-2 font-semibold text-zinc-100 cursor-pointer">
                {t('Series in your library ({n})', { n: discoveredSubprefixes.length })}
              </summary>
              <div className="px-3 pb-3 space-y-2">
                <p className="text-zinc-400">
                  {t('Maps whose names begin alike, for example ctf_ns_. A click on a name makes a prefix of your own from it, the eye shows its maps.')}
                </p>
                <input
                  type="search"
                  value={seriesQuery}
                  onChange={(e) => setSeriesQuery(e.target.value)}
                  aria-label={t('Search the series')}
                  placeholder={t('Search the series')}
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
                />
                {series.length === 0 && <p className="text-zinc-500">{t('No series has this in its name.')}</p>}
                <div className="flex flex-wrap gap-1.5 max-h-60 overflow-y-auto">
                  {series.map(({ subprefix, count }) => (
                    <span key={subprefix} className="flex items-center rounded bg-zinc-900 border border-zinc-800 font-mono text-[11px] text-zinc-300">
                      <button
                        type="button"
                        onClick={() => useSeries(subprefix)}
                        title={t('Make a prefix of your own from {name}', { name: subprefix })}
                        className="px-2 py-1 hover:text-emerald-200 cursor-pointer"
                      >
                        {subprefix} <span className="text-zinc-500">({count})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onShowSeries(subprefix);
                          requestClose();
                        }}
                        aria-label={t('Show the maps of {name}', { name: subprefix })}
                        title={t('Show the maps of {name}', { name: subprefix })}
                        className="p-1.5 text-zinc-500 hover:text-emerald-200 cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            </details>
          )}

          <details className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-950/70">
            <summary className="px-3 py-2 font-semibold text-zinc-100 cursor-pointer">
              {t('More: try a name, rules in a file')}
            </summary>
            <div className="px-3 pb-3 space-y-3">
              <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3 flex items-center justify-between gap-3">
                <div className="flex-1">
                  <div className="text-[11px] text-zinc-400 mb-1">
                    {t('Live classifier tester (type any map name):')}
                  </div>
                  <input
                    type="text"
                    value={testMapName}
                    onChange={(e) => setTestMapName(e.target.value)}
                    placeholder={t('e.g. ctf_cs_747, ctf_ttw_bunker, tw_cathedral...')}
                    className="w-full bg-zinc-900 border border-zinc-800 rounded px-2.5 py-1 font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                {liveTestResult && (
                  <div className="bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 shrink-0 min-w-56">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: liveTestResult.badgeColor }}
                      />
                      <span className="font-bold text-zinc-100 truncate">
                        {tText(liveTestResult.modeGroupName)}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-zinc-400 mt-0.5">
                      {t('Prefix:')} <span className="text-emerald-300">{liveTestResult.prefix}</span>
                      {liveTestResult.subprefix
                        ? ` • ${t('Series: {subprefix}', { subprefix: liveTestResult.subprefix })}`
                        : ''}
                    </div>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportJson}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> {t('Save the rules to a file')}
                </button>
                <label className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" /> {t('Read rules from a file')}
                  <input type="file" accept=".json" onChange={handleImportJson} className="hidden" />
                </label>
              </div>
            </div>
          </details>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-zinc-800 bg-zinc-950/70 flex items-center justify-between gap-3">
          {askClose ? (
            <UnsavedQuestion onDiscard={onClose} onKeep={() => setAskClose(false)} />
          ) : (
            <span role="alert" className="text-xs text-red-300">{error}</span>
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={requestClose}
              className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 cursor-pointer"
            >
              {t('Cancel')}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveAll}
              className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white shadow-lg shadow-emerald-950/50 cursor-pointer"
            >
              {saving ? t('Saving...') : t('Save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
