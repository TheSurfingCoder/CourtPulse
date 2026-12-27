import { formatSurfaceLabel } from './filterLabels';

// Typical playing surfaces per sport, offered in the create/edit court forms
// alongside surfaces already recorded for that sport. Values are OpenStreetMap
// surface=* tags and must exist in the backend's surface_type_enum.
export const SPORT_SURFACE_PRESETS: Record<string, readonly string[]> = {
  american_football: ['grass', 'artificial_turf'],
  baseball: ['grass', 'dirt', 'artificial_turf'],
  basketball: ['wood', 'asphalt', 'concrete', 'acrylic', 'rubber'],
  beachvolleyball: ['sand'],
  handball: ['wood', 'asphalt', 'concrete'],
  pickleball: ['acrylic', 'asphalt', 'concrete', 'wood'],
  soccer: ['grass', 'artificial_turf', 'dirt'],
  tennis: ['acrylic', 'asphalt', 'concrete', 'clay', 'grass', 'artificial_turf'],
  volleyball: ['wood', 'sand', 'grass'],
};

const OTHER_SURFACE = 'other';

const ALL_PRESET_SURFACES = Array.from(
  new Set(Object.keys(SPORT_SURFACE_PRESETS).reduce<string[]>(
    (all, sport) => all.concat(SPORT_SURFACE_PRESETS[sport]),
    []
  ))
);

/**
 * Surface options for a sport: its presets merged with surfaces already recorded
 * for it, deduplicated, sorted by label, with "Other" last. Sports without presets
 * (e.g. "other") get every preset surface.
 */
export function getSurfaceOptionsForSport(
  sport: string,
  surfacesBySport: Record<string, string[]>
): string[] {
  if (!sport) return [];

  const key = sport.toLowerCase();
  const presets = SPORT_SURFACE_PRESETS[key] ?? ALL_PRESET_SURFACES;
  const recorded = surfacesBySport[sport] ?? surfacesBySport[key] ?? [];

  const options = new Set<string>();
  for (const surface of [...presets, ...recorded]) {
    const value = surface.toLowerCase();
    if (value !== 'unknown' && value !== OTHER_SURFACE) options.add(value);
  }

  return [
    ...Array.from(options).sort((a, b) => formatSurfaceLabel(a).localeCompare(formatSurfaceLabel(b))),
    OTHER_SURFACE,
  ];
}
