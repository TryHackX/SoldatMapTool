import type { PmsMapData, PmsSpawnpoint } from '@shared/pmsParser';
import { t } from '../i18n';
import type { LessonMode } from './choiceHistory';
import type { EditorValidationIssueUI } from './components/EditorRightDock';
import type { ReachPicture } from './reachPicture';

export const teamName = (team: number) => (team === 1 || team === 5 ? t('Alpha') : t('Bravo'));

export function missingFlag(team: number, everybody: boolean, flag: number): string {
  if (everybody) return flag === 14 ? t('Nobody can reach the yellow flag') : t('Nobody can reach the flag of {owner}', { owner: teamName(flag) });
  if (flag === 14) return t('{team} cannot reach the yellow flag', { team: teamName(team) });
  if (flag === team + 4) return t('{team} cannot reach its own flag', { team: teamName(team) });
  return t('{team} cannot reach the flag of {owner}', { team: teamName(team), owner: teamName(flag) });
}

/**
 * May the search say that a place is out of reach? Measured on rated maps it finds the way to every flag in capture the
 * flag, counter-strike, infiltration and trench war maps. On climbs, and so on other maps without jets, players know
 * ways that it does not.
 */
export const canRuleOut = (map: Pick<PmsMapData, 'startJetGame'>, mode: LessonMode) => mode !== 'climb' && (map.startJetGame > 0 || mode === 'trenchwars');

/** The flags out of reach as hints. In `infiltration` only Alpha takes a flag, so nothing is said of Bravo. */
export function reachHints(picture: ReachPicture | null, spawnpoints: readonly PmsSpawnpoint[], infiltration = false): EditorValidationIssueUI[] {
  if (!picture?.complete) return [];
  return picture.teams.filter(({ team }) => !infiltration || team === 1).flatMap(({ team, everybody, missedFlags }) => missedFlags.map((flag) => {
    const at = spawnpoints.find((s) => s.active && s.team === flag);
    return {
      id: `reach_${team}_${flag}`, severity: 'hint' as const, message: missingFlag(team, everybody, flag),
      ...(at && { focusPoint: { x: at.x, y: at.y, radius: 40 }, focusBounds: { left: at.x - 200, right: at.x + 200, top: at.y - 200, bottom: at.y + 200 } }),
    };
  }));
}
