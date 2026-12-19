export type RelaxActivityId =
  | 'satisfying'
  | 'cleaning'
  | 'audiobook'
  | 'cozy_cabin'
  | 'nature'
  | 'hdr_demo';

export type RelaxPreset = {
  id: RelaxActivityId;
  label: string;
  description: string;
  requiresVideo?: boolean;
  searchQueries?: string[];
};

const PRESETS: RelaxPreset[] = [
  {
    id: 'satisfying',
    label: 'Satisfying videos',
    description: 'Oddly satisfying clips and visuals',
    requiresVideo: true,
    searchQueries: [
      'oddly satisfying compilation 4k',
      'satisfying sand art relaxing',
      'satisfying kinetic sand no talking',
    ],
  },
  {
    id: 'cleaning',
    label: 'Cleaning / ASMR',
    description: 'Rug cleaning, power washing, and calm chores',
    requiresVideo: true,
    searchQueries: [
      'rug cleaning satisfying asmr',
      'carpet cleaning restoration relaxing',
      'power washing satisfying long',
    ],
  },
  {
    id: 'audiobook',
    label: 'Audiobook',
    description: 'Continue an in-progress Audiobookshelf title',
    requiresVideo: false,
  },
  {
    id: 'cozy_cabin',
    label: 'Cozy cabin beats',
    description: 'Warm cabin fireplace with chill downtempo',
    requiresVideo: true,
    searchQueries: [
      'cozy cabin fireplace rain ambient music',
      'cozy cabin winter night lofi fireplace',
      'cozy cabin downtempo chill beats fireplace',
    ],
  },
  {
    id: 'nature',
    label: 'Nature sounds',
    description: 'Rain, beach, forest ambiance',
    requiresVideo: true,
    searchQueries: [
      'rain on window 10 hours black screen',
      'ocean waves beach ambiance 4 hours',
      'forest birds stream nature sounds long',
    ],
  },
  {
    id: 'hdr_demo',
    label: 'Stunning HDR demos',
    description: 'Landscape and demo reels',
    requiresVideo: true,
    searchQueries: [
      '4K HDR nature landscape demo',
      'HDR dolby vision nature showcase',
      '4K HDR earth aerial cinematic',
    ],
  },
];

export function listRelaxPresets(): RelaxPreset[] {
  return PRESETS;
}

export function getRelaxPreset(id: string): RelaxPreset | null {
  return PRESETS.find((p) => p.id === id) || null;
}

export function pickSearchQuery(preset: RelaxPreset, seed = Date.now()): string | null {
  const queries = preset.searchQueries || [];
  if (!queries.length) return null;
  return queries[seed % queries.length] || queries[0];
}
