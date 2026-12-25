export const COURSE_BIOMES = ['forest', 'jungle', 'desert', 'winter', 'industrial'] as const;
export type CourseBiome = typeof COURSE_BIOMES[number];
export type SceneryRole = 'tree' | 'canopy' | 'landmark' | 'bush' | 'grass' | 'rock' | 'base' | 'supply' | 'fence' | 'cloud' | 'sun' | 'moon' | 'shadow' | 'vine' | 'glow' | 'panel' | 'girder' | 'ladder' | 'panorama';
