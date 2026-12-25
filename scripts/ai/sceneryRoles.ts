import { COURSE_BIOMES, type CourseBiome, type SceneryRole } from '../../src/shared/courseScenery';
import { fitsPascalShortString } from '../../src/shared/pmsParser';
import type { DirFileEntry } from '../../src/server/assetResolver';

// Only known, small scenery families. Never infer a tree from arbitrary substrings in archive
// filenames: those include baked layers, sprite sheets and unrelated pictures.
type Recipe = Partial<Record<SceneryRole, string>>;
const shared: Recipe = {
  cloud: 'cloud2 amb_cloud-sk cloud amb_cloud1-sk fx_p_cloud1 fx_p_cloud2 fx_p_cloud3 fx_p_cloud4 fx_p_cloud5',
  sun: 'amb_sun-sk',
  moon: 'amb_moon-half-sk',
  rock: 'boulder057 boulder092 boulder007 boulder003 boulder059 rubble rocks rocks2',
  base: 'bunker bunker3 bunker2',
  supply: 'sandbags sandbags2 sandbags3 sandbags4 sandbags5 sandbags6 crate crate2 crate3 crate4 barrel barrel2 barrel3 o_barrel1-sk',
  fence: 'ff-fence1 o_railing-sk fence',
  shadow: 'shw_lin_center-sk',
  glow: 'fx_li_spot1-sk',
};
const recipes: Record<CourseBiome, Recipe> = {
  forest: {
    tree: 'tree tree2 tree3 tree4 tree5 tree6 tree7 s_tree1 swamptree2',
    canopy: 'xt_ap_tree_01 tree6',
    landmark: 'ff-lighthouse ff-statue',
    fence: 'xt_ap_fence_01 ff-fence1',
    bush: 'bush bush5 bush8 bush9 bush3 bush2 bush4 bush6 bush7 veg_bush_35 veg_bush_16',
    grass: 'grass grass2 grass3 grass4 grass5 grass6 veg_grass_6 veg_grass_1 veg_grass_2 veg_grass_3 veg_grass_4 veg_grass_5',
  },
  jungle: {
    tree: 'jungletree jungletree2 veg_palm_8 veg_palm_7 veg_palm_15 s_tree2',
    canopy: 'veg_palm_8 veg_palm_15',
    landmark: 'ff-statue ff-pilar',
    bush: 'junglebush junglebush3 junglebush5 jungleflora junglebush2 junglebush4 veg_tropic_12 veg_tropic_13',
    grass: 'grass3 grass6 xt_jh_grass01 veg_grass_1 veg_grass_2 veg_grass_3',
    vine: 'veg_vine_1 veg_vine_2 veg_vine_4 veg_vine_5 veg_vine_6 veg_vine_10 liana liana2 liana3',
  },
  desert: {
    tree: '_dcactus6 _dcactus2 _dcactus3 _dcactus5 _dcactus1',
    canopy: '_dcactus6 veg_palm_7',
    landmark: 'ff-pilar ff-statue',
    bush: '_dbush1 _dflower1 veg_dead_4 veg_dead_5 veg_dead_6 veg_dead_7',
    grass: 'grass3yellow grass3 rubble3',
    rock: 'boulder057 boulder092 boulder059 boulder001',
  },
  winter: {
    tree: 'ff-tree1 ff-tree2 ff-tree3 ff-tree4 mnp-deadtree1',
    canopy: 'ff-tree1',
    landmark: 'ff-lighthouse tw_tk_lantern1',
    fence: 'xt_ap_fence_01 ff-fence1',
    bush: 'ff-bush1 tw_rime_snow',
    grass: 'ff-grass1 tw_rime_snow',
    rock: 'xt_jh_stone01 boulder007 boulder059',
  },
  industrial: {
    tree: 'rir-city01 rir-city03 rir-building3 rir-building6 rir-building7 rir-building1 rir-building4 rir-building5',
    canopy: 'rir-city01 rir-city03',
    landmark: 'tw_tk_epyl tw_tk_lantern1',
    bush: 'rubble rubble2 mnp-rubble18',
    grass: 'rubble rubble2',
    base: 'rir-container1 o_container1_side-sk bunker2',
    supply: 'cratebox crate crate2 crate3 crate4 barrel2 barrel3 o_barrel2-sk',
    fence: 'o_railing-sk militia_fence',
  },
};
const stems = new Set([...Object.values(shared), ...Object.values(recipes).flatMap(r => Object.values(r))]
  .flatMap(items => items.split(' ')));
const stem = (name: string) => name.replace(/\.(bmp|png)$/i, '').toLowerCase();

const families: Array<[RegExp, SceneryRole, CourseBiome?]> = [
  [/^boulder\d{2,3}$/, 'rock'], [/^(?:barrel|crate|sandbags)\d{1,2}$/, 'supply'],
  [/^(?:veg_bush_(?!3[0-4]$)|bush)\d{1,2}$/, 'bush', 'forest'],
  [/^(?:veg_grass_|grass)\d{1,2}$/, 'grass', 'forest'],
  [/^(?:(?:swamp)?tree_?|veg_(?:coh_)?tree_)\d{1,3}$/, 'tree', 'forest'],
  [/^veg_big_tree_\d{1,2}$/, 'canopy', 'forest'],
  [/^(?:veg_palm_|jungletree)\d{1,2}$/, 'tree', 'jungle'],
  [/^veg_bamboo_\d{1,2}$/, 'canopy', 'jungle'],
  [/^(?:veg_tropic_(?!2[0-4]$)|junglebush)\d{1,2}$/, 'bush', 'jungle'],
  [/^(?:veg_vine_|liana)\d{1,2}$/, 'vine', 'jungle'],
  [/^veg_dead_1[3-9]$/, 'tree', 'winter'],
  [/^veg_dead_\d{1,2}$/, 'bush', 'desert'],
  [/^_dcactus\d{1,2}$/, 'tree', 'desert'],
  [/^ff-tree\d{1,2}$/, 'tree', 'winter'],
  [/^rir-(?:city|building)\d{1,2}[a-z]?$/, 'tree', 'industrial'],
  [/^mnp-tower[145]$/, 'landmark', 'industrial'],
];

function expandedRecipes(files: DirFileEntry[]) {
  const result = new Map(COURSE_BIOMES.map(id => [id, { ...shared, ...recipes[id] }]));
  for (const file of files) {
    if (file.sourcePriority || !/^[a-z0-9_-]+\.(png|bmp)$/i.test(file.diskName) || !fitsPascalShortString(file.diskName, 50)) continue;
    const key = stem(file.diskName);
    const name = key.replace(/^s_(.+)_[a-z0-9]{13}$/, '$1');
    if (stems.has(name)) continue;
    const family = families.find(([pattern]) => pattern.test(name));
    if (!family) continue;
    const [, role, biome] = family;
    for (const [id, recipe] of result) {
      if (biome && id !== biome) continue;
      const names = recipe[role] ?? '';
      if (!names.split(' ').includes(key)) recipe[role] = (names + ' ' + key).trim();
    }
  }
  return result;
}

/** Semantic labels only. The visual dataset separately propagates them to
 * byte-identical copies, never to an unrelated image with a similar name. */
export function indexedSceneryRoles(files: DirFileEntry[]) {
  const labels = new Map<string, Array<{ biome: CourseBiome; role: SceneryRole }>>();
  for (const [biome, recipe] of expandedRecipes(files)) {
    for (const [role, names] of Object.entries(recipe) as [SceneryRole, string][]) {
      for (const key of names.split(' ')) {
        const values = labels.get(key) ?? [];
        values.push({ biome, role });
        labels.set(key, values);
      }
    }
  }
  return labels;
}
