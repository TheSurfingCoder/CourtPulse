const SPORT_LABELS: Record<string, string> = {
  american_football: 'American Football',
  baseball: 'Baseball',
  basketball: 'Basketball',
  beachvolleyball: 'Beach Volleyball',
  handball: 'Handball',
  other: 'Other',
  pickleball: 'Pickleball',
  soccer: 'Soccer',
  tennis: 'Tennis',
  volleyball: 'Volleyball',
};

const SURFACE_LABELS: Record<string, string> = {
  acrylic: 'Acrylic (Hard/Sport Court)',
  artificial_turf: 'Artificial Turf',
  asphalt: 'Asphalt',
  clay: 'Clay',
  concrete: 'Concrete',
  dirt: 'Dirt',
  grass: 'Grass',
  other: 'Other',
  rubber: 'Rubber',
  sand: 'Sand',
  synthetic: 'Synthetic',
  unknown: 'Unknown',
  wood: 'Wood',
};

// Fallback for values added to the database enums before a label is added here.
function humanizeValue(value: string): string {
  return value
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

export function formatSportLabel(sport: string): string {
  return SPORT_LABELS[sport.toLowerCase()] ?? humanizeValue(sport);
}

export function formatSurfaceLabel(surface: string): string {
  return SURFACE_LABELS[surface.toLowerCase()] ?? humanizeValue(surface);
}
