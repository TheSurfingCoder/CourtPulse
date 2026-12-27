/**
 * Pure helpers for the map's "Search this area" flow.
 * Bboxes are [west, south, east, north] in degrees.
 */

export type Bbox = [number, number, number, number];

/** The backend rejects searches at or below this zoom level. */
export const MIN_SEARCH_ZOOM = 11;

/** Highlight the search button once more than this share of the visible map is unsearched. */
export const UNSEARCHED_SHARE_THRESHOLD = 0.1;

const COVERAGE_SAMPLES_PER_AXIS = 20;

export function canSearchAtZoom(zoom: number): boolean {
  return zoom > MIN_SEARCH_ZOOM;
}

interface BoundsLike {
  getWest(): number;
  getSouth(): number;
  getEast(): number;
  getNorth(): number;
}

export function boundsToBbox(bounds: BoundsLike): Bbox {
  return [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
}

function containsPoint([west, south, east, north]: Bbox, lng: number, lat: number): boolean {
  return lng >= west && lng <= east && lat >= south && lat <= north;
}

/**
 * Share (0..1) of `target` covered by the union of `searched`, estimated on an
 * evenly spaced grid of sample points so overlapping searched areas count once.
 */
export function coveredShare(target: Bbox, searched: Bbox[]): number {
  if (searched.length === 0) return 0;

  const [west, south, east, north] = target;
  const n = COVERAGE_SAMPLES_PER_AXIS;
  let covered = 0;

  for (let i = 0; i < n; i++) {
    const lng = west + ((i + 0.5) / n) * (east - west);
    for (let j = 0; j < n; j++) {
      const lat = south + ((j + 0.5) / n) * (north - south);
      if (searched.some(bbox => containsPoint(bbox, lng, lat))) covered++;
    }
  }

  return covered / (n * n);
}

export function needsNewSearch(visible: Bbox, zoom: number, searched: Bbox[]): boolean {
  if (!canSearchAtZoom(zoom)) return false;
  return 1 - coveredShare(visible, searched) > UNSEARCHED_SHARE_THRESHOLD;
}

/** Grow a bbox by `ratio` of its size on every side. */
export function padBbox([west, south, east, north]: Bbox, ratio: number): Bbox {
  const padLng = (east - west) * ratio;
  const padLat = (north - south) * ratio;
  return [west - padLng, Math.max(south - padLat, -90), east + padLng, Math.min(north + padLat, 90)];
}
