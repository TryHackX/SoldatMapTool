import { inEnglish } from './i18n';

export interface ModeGroupDefinition {
  id: string;
  name: string;
  shortName: string;
  badgeColor: string;
  defaultPrefixes: string[];
}

export interface CustomPrefixRule {
  id: string;
  name: string;               // e.g. "SCTFL League", "RSCS Extra", "NS Clan Maps"
  prefixes: string[];         // e.g. ["ctf_ns_", "sctfl_"]
  pattern?: string;           // optional wildcard (e.g. "*_f", "*arena*") or "/regex/i"
  badgeColor: string;         // badge colour (hex)
  targetGroupId?: string;     // an existing group id (e.g. 'rscs', 'trenchwars') attaches the rule to that group; otherwise it gets its own group
  priority: number;           // higher = checked earlier
  enabled: boolean;
}

export interface MapClassification {
  prefix: string;             // e.g. "ctf_cs_", "tw_", "ctf_tw_", "ctf_", "__none__"
  modeGroupId: string;        // e.g. "rscs", "trenchwars", "ctf", "climb", "custom:..."
  modeGroupName: string;
  badgeColor: string;
  subprefix: string | null;   // e.g. "ctf_ns_" for "ctf_ns_arena" when the general "ctf_" matched
}

export const BUILTIN_MODE_GROUPS: ModeGroupDefinition[] = [
  {
    id: 'ctf',
    name: inEnglish('capture_the_flag_ctf'),
    shortName: inEnglish('ctf'),
    badgeColor: '#ef4444',
    defaultPrefixes: ['ctf_', 'sctf_'],
  },
  {
    id: 'rscs',
    name: inEnglish('rscs_counter_strike_2'),
    shortName: inEnglish('rscs'),
    badgeColor: '#f59e0b',
    defaultPrefixes: ['ctf_cs_', 'ctf_de_', 'cs_', 'de_', 'aim_', 'awp_', 'fy_', 'as_', 'es_', 'ka_', 'he_'],
  },
  {
    id: 'trenchwars',
    name: inEnglish('trenchwars_tw_ttw'),
    shortName: inEnglish('trenchwars'),
    badgeColor: '#f97316',
    defaultPrefixes: ['tw_', 'ttw_', 'ctf_tw_', 'ctf_ttw_', 'inf_tw_', 'htf_tw_', 'dm_tw_'],
  },
  {
    id: 'climb',
    name: inEnglish('climb_kreedz_race'),
    shortName: inEnglish('climb_race'),
    badgeColor: '#10b981',
    defaultPrefixes: [
      'kz_',
      'cl_',
      'climb_',
      'rce_',
      'race_',
      'ctf_rce_',
      'ctf_kz_',
      'ctf_cl_',
      'hc_',
      'bh_',
      'obst_',
      'run_',
      'surf_',
      'jmp_',
      'jump_',
    ],
  },
  {
    id: 'inf',
    name: inEnglish('infiltration_inf'),
    shortName: inEnglish('inf'),
    badgeColor: '#3b82f6',
    defaultPrefixes: ['inf_'],
  },
  {
    id: 'htf',
    name: inEnglish('hold_the_flag_htf'),
    shortName: inEnglish('htf'),
    badgeColor: '#eab308',
    defaultPrefixes: ['htf_'],
  },
  {
    id: 'dm',
    name: inEnglish('deathmatch_tm_pm_rm'),
    shortName: inEnglish('dm_classic'),
    badgeColor: '#94a3b8',
    defaultPrefixes: ['__none__', 'dm_', 'tm_', 'tdm_', 'pm_', 'rm_', 'rambo_', 'ffa_'],
  },
  {
    id: 'sniper',
    name: inEnglish('longshot_sniper'),
    shortName: inEnglish('longshot'),
    badgeColor: '#8b5cf6',
    defaultPrefixes: ['ls_', 'ctf_ls_', 'sniper_', 'snip_', 'bar_', 'b82_', 'r77_'],
  },
  {
    id: 'hns_zombie',
    name: inEnglish('hide_seek_zombie_rpg'),
    shortName: inEnglish('hns_zombie'),
    badgeColor: '#ec4899',
    defaultPrefixes: ['hns_', 'zrpg_', 'zm_', 'ze_', 'zomb_', 'zombie_', 'hex_', 'rpg_', 'surv_', 'coop_', 'boss_'],
  },
  {
    id: 'weapon_arena',
    name: inEnglish('weapon_arenas_knife_m79_saw'),
    shortName: inEnglish('weapon_arenas'),
    badgeColor: '#06b6d4',
    defaultPrefixes: ['kn_', 'knife_', 'm79_', 'nad_', 'nade_', 'saw_', 'chainsaw_', 'law_', 'flamer_', 'bow_', 'dgl_', 'deagle_'],
  },
  {
    id: 'sports_fun',
    name: inEnglish('dodgeball_sports_fun'),
    shortName: inEnglish('sport_fun'),
    badgeColor: '#f43f5e',
    defaultPrefixes: ['db_', 'dodge_', 'ball_', 'fb_', 'foot_', 'vol_', 'vlk_', 'disk_', 'kbx_', 'pong_', 'fun_', 'maze_', 'box_', 'arena_'],
  },
  {
    id: 'kb',
    name: inEnglish('knife_basketball_kb'),
    shortName: inEnglish('knife_basketball'),
    badgeColor: '#ea580c',
    defaultPrefixes: ['kb_'],
  },
  {
    id: 'realistic',
    name: inEnglish('realistic_tactical'),
    shortName: inEnglish('realistic'),
    badgeColor: '#84cc16',
    defaultPrefixes: ['real_', 'rl_', 'tac_', 'war_', 'mil_', 'ww2_', 'dday_'],
  },
  {
    id: 'other',
    name: inEnglish('other_custom_prefixes'),
    shortName: inEnglish('other'),
    badgeColor: '#64748b',
    defaultPrefixes: [],
  },
];

const BUILTIN_GROUP_MAP = new Map<string, ModeGroupDefinition>(
  BUILTIN_MODE_GROUPS.map((g) => [g.id, g])
);

/** Only deviations from the factory assignments. A null assignment disables the built-in match. */
export type BuiltinPrefixOverrides = Record<string, string | null>;

export function readBuiltinPrefixOverrides(raw: unknown, ignoreInvalid = false): BuiltinPrefixOverrides {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (ignoreInvalid) return {};
    throw Error(inEnglish('the_groups_of_the_built_in_prefixes'));
  }
  const overrides: BuiltinPrefixOverrides = {};
  for (const [prefix, group] of Object.entries(raw)) {
    const original = BUILTIN_MODE_GROUPS.find(g => g.defaultPrefixes.includes(prefix));
    if (!original || (group !== null && (typeof group !== 'string' || !BUILTIN_GROUP_MAP.has(group)))) {
      if (ignoreInvalid) continue;
      throw Error(inEnglish('the_groups_of_the_built_in_prefixes'));
    }
    if (group !== original.id) overrides[prefix] = group;
  }
  return overrides;
}

export interface CompiledClassifier {
  classify: (mapBaseName: string) => MapClassification;
  getGroupMeta: (groupId: string) => { id: string; name: string; shortName: string; badgeColor: string; isCustom: boolean };
  getPrefixMeta: (prefix: string) => { prefix: string; label: string; modeGroupId: string; modeName: string; badgeColor: string };
}

interface PrefixMatcherEntry {
  prefix: string;
  groupId: string;
  groupName: string;
  badgeColor: string;
  priorityTier: number; // 2 = user custom rule, 1 = built-in rule
  userPriority: number;
}

interface PatternMatcherEntry {
  regex: RegExp;
  pseudoPrefix: string;
  groupId: string;
  groupName: string;
  badgeColor: string;
  userPriority: number;
}

/** `none` are the words for "no prefix" beside the English one */
export function normalizePrefixToken(raw: string, none: string[] = []): string {
  const clean = raw.trim().toLowerCase();
  if (!clean) return '';
  if (clean === '__none__' || clean === 'none' || none.includes(clean)) return '__none__';
  return clean.endsWith('_') ? clean : `${clean}_`;
}

function compileWildcardOrRegex(patternStr: string): RegExp | null {
  const trimmed = patternStr.trim();
  if (!trimmed) return null;
  try {
    if (trimmed.startsWith('/') && trimmed.lastIndexOf('/') > 0) {
      const lastSlash = trimmed.lastIndexOf('/');
      const body = trimmed.slice(1, lastSlash);
      // 'g' / 'y' make RegExp.test() stateful (lastIndex), which would misclassify every other map
      const flags = (trimmed.slice(lastSlash + 1) || 'i').replace(/[gy]/g, '');
      return new RegExp(body, flags.includes('i') ? flags : `${flags}i`);
    }
    // Wildcard (* and ?) -> RegExp
    const escaped = trimmed.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${escaped}$`, 'i');
  } catch {
    return null;
  }
}

/**
 * Compiles built-in Soldat modes + user custom prefix/category rules into an ultra-fast
 * Longest-Prefix-First classifier capable of classifying 100,000 maps in ~15ms.
 */
export function createMapClassifier(customRules: CustomPrefixRule[] = [], overrides: BuiltinPrefixOverrides = {}): CompiledClassifier {
  const prefixEntries: PrefixMatcherEntry[] = [];
  const patternEntries: PatternMatcherEntry[] = [];
  const customGroupMeta = new Map<
    string,
    { id: string; name: string; shortName: string; badgeColor: string; isCustom: boolean }
  >();
  const prefixMetaLookup = new Map<
    string,
    { prefix: string; label: string; modeGroupId: string; modeName: string; badgeColor: string }
  >();

  // 1. Register built-in mode prefixes
  for (const original of BUILTIN_MODE_GROUPS) {
    for (const rawPfx of original.defaultPrefixes) {
      const assignment = overrides[rawPfx];
      if (assignment === null) continue;
      const grp = BUILTIN_GROUP_MAP.get(assignment ?? original.id)!;
      const pfx = rawPfx === '__none__' ? '__none__' : normalizePrefixToken(rawPfx);
      if (!pfx) continue;
      if (pfx !== '__none__') {
        prefixEntries.push({
          prefix: pfx,
          groupId: grp.id,
          groupName: grp.name,
          badgeColor: grp.badgeColor,
          priorityTier: 1,
          userPriority: 0,
        });
      }
      prefixMetaLookup.set(pfx, {
        prefix: pfx,
        label: pfx === '__none__' ? inEnglish('no_prefix') : pfx,
        modeGroupId: grp.id,
        modeName: grp.name,
        badgeColor: grp.badgeColor,
      });
    }
  }

  // 2. Register user custom rules (higher priority than built-in!)
  const activeRules = customRules
    .filter((r) => r && r.enabled !== false)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

  // Rules come highest priority first: the first rule naming a prefix replaces the built-in label once and keeps
  // it, the same rule that wins map matching (and `__none__` classification uses this label directly)
  const customLabelled = new Set<string>();
  for (const rule of activeRules) {
    const targetBuiltIn = rule.targetGroupId ? BUILTIN_GROUP_MAP.get(rule.targetGroupId) : undefined;
    const groupId = targetBuiltIn ? targetBuiltIn.id : `custom:${rule.id}`;
    const groupName = targetBuiltIn ? targetBuiltIn.name : rule.name || inEnglish('custom_category');
    const badgeColor = rule.badgeColor || targetBuiltIn?.badgeColor || '#a855f7';

    if (!targetBuiltIn) {
      customGroupMeta.set(groupId, {
        id: groupId,
        name: groupName,
        shortName: groupName,
        badgeColor,
        isCustom: true,
      });
    }

    for (const rawPfx of rule.prefixes || []) {
      const pfx = normalizePrefixToken(rawPfx);
      if (!pfx) continue;
      if (pfx !== '__none__') {
        prefixEntries.push({
          prefix: pfx,
          groupId,
          groupName,
          badgeColor,
          priorityTier: 2,
          userPriority: rule.priority ?? 10,
        });
      }
      if (customLabelled.has(pfx)) continue;
      customLabelled.add(pfx);
      prefixMetaLookup.set(pfx, {
        prefix: pfx,
        label: pfx === '__none__' ? inEnglish('no_prefix') : pfx,
        modeGroupId: groupId,
        modeName: groupName,
        badgeColor,
      });
    }

    if (rule.pattern?.trim()) {
      const rx = compileWildcardOrRegex(rule.pattern);
      if (rx) {
        const pseudoPrefix =
          rule.prefixes && rule.prefixes.length > 0
            ? normalizePrefixToken(rule.prefixes[0])
            : `[${rule.name}]`;
        patternEntries.push({
          regex: rx,
          pseudoPrefix,
          groupId,
          groupName,
          badgeColor,
          userPriority: rule.priority ?? 10,
        });
        if (!prefixMetaLookup.has(pseudoPrefix)) {
          prefixMetaLookup.set(pseudoPrefix, {
            prefix: pseudoPrefix,
            label: pseudoPrefix,
            modeGroupId: groupId,
            modeName: groupName,
            badgeColor,
          });
        }
      }
    }
  }

  // Sort prefix matchers:
  // 1) Longest prefix first (so "ctf_ttw_" & "ctf_cs_" ALWAYS beat "ctf_"!)
  // 2) User tier (2) beats built-in tier (1) when exact same prefix length
  // 3) Higher userPriority beats lower
  prefixEntries.sort((a, b) => {
    if (b.prefix.length !== a.prefix.length) {
      return b.prefix.length - a.prefix.length;
    }
    if (b.priorityTier !== a.priorityTier) {
      return b.priorityTier - a.priorityTier;
    }
    return b.userPriority - a.userPriority;
  });

  // Group prefix entries by first character for O(1) bucket lookup on 100k maps.
  const buckets = new Map<string, PrefixMatcherEntry[]>();
  for (const entry of prefixEntries) {
    const ch = entry.prefix[0];
    let list = buckets.get(ch);
    if (!list) {
      list = [];
      buckets.set(ch, list);
    }
    list.push(entry);
  }

  const getGroupMeta = (groupId: string) => {
    const builtIn = BUILTIN_GROUP_MAP.get(groupId);
    if (builtIn) {
      return {
        id: builtIn.id,
        name: builtIn.name,
        shortName: builtIn.shortName,
        badgeColor: builtIn.badgeColor,
        isCustom: false,
      };
    }
    const custom = customGroupMeta.get(groupId);
    if (custom) return custom;
    return {
      id: 'other',
      name: inEnglish('other_custom'),
      shortName: inEnglish('other'),
      badgeColor: '#64748b',
      isCustom: false,
    };
  };

  const getPrefixMeta = (prefix: string) => {
    const known = prefixMetaLookup.get(prefix);
    if (known) return known;
    return {
      prefix,
      label: prefix === '__none__' ? inEnglish('no_prefix') : prefix,
      modeGroupId: 'other',
      modeName: inEnglish('other_custom_prefixes'),
      badgeColor: '#64748b',
    };
  };

  const classify = (mapBaseName: string): MapClassification => {
    const rawTrimmed = mapBaseName.trim();
    // Fix rare typo like "ctf._ow" -> "ctf_ow"
    const normalizedForMatch = rawTrimmed
      .replace(/^(ctf|inf|htf|tw|ttw|kz|cl|ls|rce|hns|dm)\._/i, '$1_')
      .toLowerCase();

    // 1. First matching custom wildcard/regex pattern (patterns are ordered by rule priority)
    let patternHit: PatternMatcherEntry | null = null;
    for (const pat of patternEntries) {
      if (pat.regex.test(rawTrimmed)) {
        patternHit = pat;
        break;
      }
    }

    // 2. Longest-Prefix-First bucket
    let prefixHit: PrefixMatcherEntry | null = null;
    if (normalizedForMatch.length > 0) {
      const bucket = buckets.get(normalizedForMatch[0]);
      if (bucket) {
        for (let i = 0; i < bucket.length; i++) {
          if (normalizedForMatch.startsWith(bucket[i].prefix)) {
            prefixHit = bucket[i];
            break;
          }
        }
      }
    }

    // A pattern beats built-in prefixes and custom prefix rules of lower or equal priority;
    // a custom prefix rule with a higher priority than the pattern's rule wins.
    if (
      patternHit &&
      (!prefixHit || prefixHit.priorityTier === 1 || patternHit.userPriority >= prefixHit.userPriority)
    ) {
      return {
        prefix: patternHit.pseudoPrefix,
        modeGroupId: patternHit.groupId,
        modeGroupName: patternHit.groupName,
        badgeColor: patternHit.badgeColor,
        subprefix: extractCompoundSubprefix(normalizedForMatch, patternHit.pseudoPrefix),
      };
    }
    if (prefixHit) {
      return {
        prefix: prefixHit.prefix,
        modeGroupId: prefixHit.groupId,
        modeGroupName: prefixHit.groupName,
        badgeColor: prefixHit.badgeColor,
        subprefix: extractCompoundSubprefix(normalizedForMatch, prefixHit.prefix),
      };
    }

    // 3. Fallback: generic first-token prefix or __none__
    const genericMatch = normalizedForMatch.match(/^([a-z0-9!$-]{1,14}_)/);
    if (!genericMatch) {
      const dmMeta = getPrefixMeta('__none__');
      return {
        prefix: '__none__',
        modeGroupId: dmMeta.modeGroupId,
        modeGroupName: dmMeta.modeName,
        badgeColor: dmMeta.badgeColor,
        subprefix: null,
      };
    }

    const pfx = genericMatch[1];
    return {
      prefix: pfx,
      modeGroupId: 'other',
      modeGroupName: inEnglish('other_custom_prefixes'),
      badgeColor: '#64748b',
      subprefix: extractCompoundSubprefix(normalizedForMatch, pfx),
    };
  };

  return { classify, getGroupMeta, getPrefixMeta };
}

/**
 * Extracts a 2-part series subprefix (e.g. "ctf_ns_" from "ctf_ns_arena")
 * when the primary matched prefix is single-part (e.g. "ctf_").
 */
function extractCompoundSubprefix(lowerMapName: string, matchedPrefix: string): string | null {
  // Only extract compound subprefix if matchedPrefix is single-segment like "ctf_"
  const firstUnderscore = matchedPrefix.indexOf('_');
  if (firstUnderscore <= 0 || firstUnderscore !== matchedPrefix.length - 1) {
    return null;
  }
  const rest = lowerMapName.slice(matchedPrefix.length);
  // Look for a short clan/author/mode tag (1..8 chars) followed by another underscore and map name
  const subMatch = rest.match(/^([a-z0-9!$-]{1,8})_[a-z0-9]/);
  if (!subMatch) return null;
  return `${matchedPrefix}${subMatch[1]}_`;
}

/**
 * Validates and normalizes untrusted rule lists (imported JSON files, HTTP request bodies, old config.json),
 * so a malformed rule can never crash the classifier or get persisted.
 */
export function sanitizeCustomRules(raw: unknown): CustomPrefixRule[] {
  return checkCustomRules(raw).rules;
}

export const MAX_CUSTOM_RULES = 500;
const MAX_RULE_PATTERN_LENGTH = 200;

/** Whether a typed wildcard / regex pattern would be kept by the sanitizer (it compiles and fits the length limit) */
export function isUsableRulePattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  return trimmed.length <= MAX_RULE_PATTERN_LENGTH && compileWildcardOrRegex(trimmed) !== null;
}

/**
 * Sanitizes like `sanitizeCustomRules` and also counts what was lost: rules skipped entirely (invalid or over the
 * limit) and patterns dropped from kept rules. A save must refuse such a list instead of silently removing them.
 */
export function checkCustomRules(raw: unknown): { rules: CustomPrefixRule[]; dropped: number; patternsLost: number } {
  if (!Array.isArray(raw)) return { rules: [], dropped: 0, patternsLost: 0 };
  const out: CustomPrefixRule[] = [];
  let patternsLost = 0;
  const seenIds = new Set<string>();
  for (const item of raw.slice(0, MAX_CUSTOM_RULES)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const name = String(r.name ?? '').trim().slice(0, 80);
    const rawPrefixes: unknown[] = Array.isArray(r.prefixes)
      ? r.prefixes
      : typeof r.prefixes === 'string'
      ? r.prefixes.split(/[,;\s]+/)
      : [];
    const prefixes = Array.from(
      new Set(rawPrefixes.map((p) => normalizePrefixToken(String(p ?? ''))).filter(Boolean))
    ).slice(0, 100);
    const pattern =
      typeof r.pattern === 'string' && r.pattern.trim() && isUsableRulePattern(r.pattern)
        ? r.pattern.trim()
        : undefined;
    if (!name || (prefixes.length === 0 && !pattern)) continue;
    if (typeof r.pattern === 'string' && r.pattern.trim() && !pattern) patternsLost++;

    let id =
      typeof r.id === 'string' && /^[\w-]{1,64}$/.test(r.id)
        ? r.id
        : `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    while (seenIds.has(id)) id = `${id}_${out.length}`;
    seenIds.add(id);

    const badgeColor =
      typeof r.badgeColor === 'string' && /^#[0-9a-f]{6}$/i.test(r.badgeColor) ? r.badgeColor : '#a855f7';
    const targetGroupId =
      typeof r.targetGroupId === 'string' && r.targetGroupId !== 'other' && BUILTIN_GROUP_MAP.has(r.targetGroupId)
        ? r.targetGroupId
        : undefined;
    const priority = Number.isFinite(Number(r.priority)) ? Math.round(Number(r.priority)) : 10;

    out.push({ id, name, prefixes, pattern, badgeColor, targetGroupId, priority, enabled: r.enabled !== false });
  }
  return { rules: out, dropped: raw.length - out.length, patternsLost };
}
