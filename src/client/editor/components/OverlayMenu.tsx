import { ChevronDown, Layers2 } from 'lucide-react';
import { MenuButton, MenuGroup, MenuItem } from '../../components/Menu';
import { t } from '../../i18n';

/** How a drawing of the Map AI becomes an overlay: with its starts, flags and kits as real ones, and over the open map or a new one */
export interface OverlayWish { marks: boolean; here: boolean }

export function OverlayMenu({ mapOpen, discards, disabled, className, onUse }: {
  mapOpen: boolean;
  /** A new map would throw away what is not saved of the open one */
  discards: boolean;
  disabled?: boolean;
  className: string;
  onUse: (wish: OverlayWish) => void;
}) {
  if (disabled) return <button type="button" disabled className={className}><Layers2 size={14} />{t('use_as_an_overlay')}</button>;
  const entries = (here: boolean) => <>
    <MenuItem title={t('you_build_everything_yourself')} onSelect={() => onUse({ marks: false, here })}>{t('only_the_picture')}</MenuItem>
    <MenuItem title={t('the_ground_is_yours_to_build')} onSelect={() => onUse({ marks: true, here })}>{t('with_starts_flags_and_kits_on_the_map')}</MenuItem>
  </>;
  return <MenuButton title={t('lies_half_see_through_over_the_map')} className={className}
    button={<><Layers2 size={14} />{t('use_as_an_overlay')}<ChevronDown size={12} /></>}>
    {mapOpen && <MenuGroup title={t('over_the_open_map')}>{entries(true)}</MenuGroup>}
    <MenuGroup title={discards ? t('a_new_empty_map_discards_the_changes') : t('a_new_empty_map')}>{entries(false)}</MenuGroup>
  </MenuButton>;
}
