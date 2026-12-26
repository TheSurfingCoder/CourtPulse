'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import Map, { Marker, Popup, MapRef, Source, Layer } from 'react-map-gl/maplibre';
import Supercluster from 'supercluster';
import * as Sentry from '@sentry/nextjs';
import { toast } from 'sonner';
import { Lock } from 'lucide-react';
import { useRouter } from 'next/navigation';
import 'maplibre-gl/dist/maplibre-gl.css';
import MapTypeToggle from './MapTypeToggle';
import EditCourtModal from './EditCourtModal';
import CreateCourtModal from './CreateCourtModal';
import NoDataModal from './NoDataModal';
import AuthRequiredModal from './AuthRequiredModal';
import { useAuth } from '../lib/auth/AuthContext';
import { AuthExpiredError } from '@/lib/api';
import {
  searchCourts,
  updateCourt,
  createCourt,
  deleteCourt,
  requestCourtDeletion,
  getCoverageAreas,
  NetworkError,
  APIError,
  RateLimitError,
  type Court,
  type CoverageArea
} from '@/lib/api';

interface CourtsMapProps {
  className?: string;
  filters: {
    sport: string[];
    surface_type: string[];
    school: boolean | undefined;
    is_public: boolean | null | undefined; // true = public, false = private, null = unknown, undefined = all
    has_lights: boolean | null | undefined; // true = has lights, false = no lights, null = unknown, undefined = all
  };
  loading: boolean;
  needsNewSearch: boolean;
  viewport: { longitude: number; latitude: number; zoom: number };
  onLoadingChange: (loading: boolean) => void;
  onNeedsNewSearchChange: (needsNewSearch: boolean) => void;
  onViewportChange: (viewport: { longitude: number; latitude: number; zoom: number }) => void;
  onRateLimitExceeded: (retryAfter: number) => void;
  availableSports: string[];
  availableSurfaces: string[];
}

export default function CourtsMap({ 
  className = '', 
  filters, 
  loading: externalLoading, 
  needsNewSearch: externalNeedsNewSearch, 
  viewport: externalViewport,
  onLoadingChange,
  onNeedsNewSearchChange,
  onViewportChange,
  onRateLimitExceeded,
  availableSports,
  availableSurfaces
}: CourtsMapProps) {

  const { user, logout } = useAuth();
  const router = useRouter();

  const [courts, setCourts] = useState<Court[]>([]);
  const [selectedCluster, setSelectedCluster] = useState<any>(null);
  const [mapLoaded, setMapLoaded] = useState(false);
  const [mapType, setMapType] = useState<'streets' | 'satellite'>('streets');
  const [editingCourt, setEditingCourt] = useState<Court | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isPlacementMode, setIsPlacementMode] = useState(false);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [pendingCourtLocation, setPendingCourtLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [viewport, setViewport] = useState(externalViewport);
  const [debouncedViewport, setDebouncedViewport] = useState(externalViewport);
  const [coverageAreas, setCoverageAreas] = useState<CoverageArea[]>([]);
  const [isNoDataModalOpen, setIsNoDataModalOpen] = useState(false);
  const [hasRequestedLocation, setHasRequestedLocation] = useState(false);

  const mapRef = useRef<MapRef | null>(null);
  const debounceTimer = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    onViewportChange(viewport);
  }, [viewport, onViewportChange]);

  // Fetch coverage areas on mount
  useEffect(() => {
    const fetchCoverageAreas = async () => {
      try {
        const areas = await getCoverageAreas();
        setCoverageAreas(areas);
      } catch (error) {
        // Silently fail - coverage areas are optional visual enhancement
        console.error('Failed to load coverage areas:', error);
      }
    };

    fetchCoverageAreas();
  }, []);

  // Helper function to get sport-specific icon
  const getSportIcon = (sportType: string): string => {
    const icons: Record<string, string> = {
      'basketball': '🏀',
      'tennis': '🎾',
      'soccer': '⚽',
      'volleyball': '🏐',
      'pickleball': '🏓',
      'beachvolleyball': '🏐',
      'american_football': '🏈',
      'baseball': '⚾',
      'other': '🏟️'
    };
    return icons[sportType] || icons['other'];
  };
  
  // Track searched areas by bbox keys (format: "west,south,east,north")
  // Set for fast lookup, array for insertion order (for eviction)
  const courtCache = useRef<Set<string>>(new Set());
  const cacheKeysOrder = useRef<string[]>([]); // Track insertion order for eviction
  // Map to track which courts belong to which bbox (for eviction only)
  const courtsByBbox = useRef<Record<string, Court[]>>({});
  const MAX_CACHE_SIZE = 10;

  // Use external needsNewSearch state only - no internal state

  // Use initialViewState centered on United States
  // Map will quickly fly to user's location once geolocation completes
  // DEBUGGING: Memoize initialViewState to prevent map re-mounting
  const initialViewState = useMemo(() => ({
    longitude: -98.5795, // Center of continental United States
    latitude: 39.8283,   // Center of continental United States
    zoom: 4              // Zoomed out to show entire US
  }), []); // Empty dependency array - never changes

  // Map render complete

  // Helper function to create cache key from bbox only (no zoom, no filters)
  const createCacheKey = (bbox: [number, number, number, number]) => {
    // Round bbox coordinates to 1 decimal place for better cache hits (0.1 degrees = ~7 miles)
    const roundedBbox = bbox.map(coord => Math.round(coord * 10) / 10);
    return roundedBbox.join(',');
  };

  // Helper function to merge courts arrays, removing duplicates by ID
  const mergeCourts = (existingCourts: Court[], newCourts: Court[]): Court[] => {
    const courtMap: Record<number, Court> = {};
    
    // Add existing courts to map
    existingCourts.forEach(court => {
      courtMap[court.id] = court;
    });
    
    // Add new courts to map (will overwrite duplicates with newer data)
    newCourts.forEach(court => {
      courtMap[court.id] = court;
    });
    
    return Object.values(courtMap);
  };

  // Helper function to check if one bbox is contained within another
  const isBboxContained = (innerBbox: [number, number, number, number], outerBbox: [number, number, number, number]) => {
    const [innerWest, innerSouth, innerEast, innerNorth] = innerBbox;
    const [outerWest, outerSouth, outerEast, outerNorth] = outerBbox;
    
    return innerWest >= outerWest && innerSouth >= outerSouth && 
           innerEast <= outerEast && innerNorth <= outerNorth;
  };

  // Helper function to calculate bbox overlap percentage
  const calculateBboxOverlap = (bbox1: [number, number, number, number], bbox2: [number, number, number, number]) => {
    const [west1, south1, east1, north1] = bbox1;
    const [west2, south2, east2, north2] = bbox2;
    
    // Calculate intersection
    const west = Math.max(west1, west2);
    const south = Math.max(south1, south2);
    const east = Math.min(east1, east2);
    const north = Math.min(north1, north2);
    
    // If no intersection, return 0
    if (west >= east || south >= north) return 0;
    
    const intersectionArea = (east - west) * (north - south);
    const unionArea = (east1 - west1) * (north1 - south1) + (east2 - west2) * (north2 - south2) - intersectionArea;
    
    return intersectionArea / unionArea;
  };


  // Helper function to check if user has moved to a new area requiring search
  const shouldTriggerNewSearch = (currentBbox: [number, number, number, number]) => {
    // If no areas have been searched, don't trigger new search (let initial search run elsewhere)
    if (courtCache.current.size === 0) return false;
    
    // Round current bbox to same precision as cache keys
    const roundedCurrentBbox: [number, number, number, number] = currentBbox.map(coord => Math.round(coord * 10) / 10) as [number, number, number, number];
    
    // Check if current area is contained within any searched area
    for (const cacheKey of Array.from(courtCache.current)) {
      const [cacheWest, cacheSouth, cacheEast, cacheNorth] = cacheKey.split(',').map(Number);
      const cacheBbox: [number, number, number, number] = [cacheWest, cacheSouth, cacheEast, cacheNorth];
      
      if (isBboxContained(roundedCurrentBbox, cacheBbox)) {
        return false; // Area is fully contained in a searched area, no need to search
      }
    }
    
    // Check if current area has < 50% overlap with ANY searched area
    // If >= 50% overlap with any searched area, we might not need a new search
    for (const cacheKey of Array.from(courtCache.current)) {
      const [cacheWest, cacheSouth, cacheEast, cacheNorth] = cacheKey.split(',').map(Number);
      const cacheBbox: [number, number, number, number] = [cacheWest, cacheSouth, cacheEast, cacheNorth];
      const overlap = calculateBboxOverlap(currentBbox, cacheBbox);
      if (overlap >= 0.5) {
        return false; // Significant overlap with searched area, no need to search
      }
    }
    
    // No overlap with any searched area - trigger new search
    return true;
  };

  // Calculate bounding box from actual map viewport bounds
  const calculateBoundingBox = (viewport: { longitude: number; latitude: number; zoom: number }) => {
    // Convert zoom level to approximate degrees per pixel
    // At zoom 0: ~360 degrees / 256 pixels = ~1.4 degrees per pixel
    // Each zoom level doubles the resolution
    const degreesPerPixel = 360 / (256 * Math.pow(2, viewport.zoom));
    
    // Approximate map container dimensions (adjust based on your actual map size)
    const mapWidth = 800;  // pixels
    const mapHeight = 600; // pixels
    
    // Calculate half-width and half-height in degrees
    const halfWidthDegrees = (mapWidth / 2) * degreesPerPixel;
    const halfHeightDegrees = (mapHeight / 2) * degreesPerPixel;
    
    // Create bounding box from actual viewport
    const bbox: [number, number, number, number] = [
      viewport.longitude - halfWidthDegrees,  // west
      viewport.latitude - halfHeightDegrees,  // south
      viewport.longitude + halfWidthDegrees,  // east
      viewport.latitude + halfHeightDegrees   // north
    ];
    
    // Calculate approximate size in miles for logging
    const avgLatitude = viewport.latitude;
    const latFactor = Math.cos(avgLatitude * Math.PI / 180); // Adjust for latitude
    const milesPerDegreeLongitude = 69.172 * latFactor;
    const milesPerDegreeLatitude = 69.172;
    
    const widthMiles = (bbox[2] - bbox[0]) * milesPerDegreeLongitude;
    const heightMiles = (bbox[3] - bbox[1]) * milesPerDegreeLatitude;
    
    return { 
      bbox, 
      widthMiles: Math.round(widthMiles * 100) / 100,
      heightMiles: Math.round(heightMiles * 100) / 100,
      degreesPerPixel: Math.round(degreesPerPixel * 1000000) / 1000000
    };
  };


  // Filter accumulated courts based on current filters (regardless of viewport)
  const filteredCourts = useMemo(() => {
    return courts.filter((court: Court) => {
      // If no sports selected, show nothing
      if (filters.sport.length === 0) return false;
      // Apply sport filter
      if (!filters.sport.includes(court.type)) return false;
      
      // If no surfaces selected, show nothing
      if (filters.surface_type.length === 0) return false;
      // Apply surface filter
      if (!filters.surface_type.includes(court.surface)) return false;
      
      // Apply school filter if school is specified
      if (filters.school !== undefined && court.school !== filters.school) return false;
      
      // Apply is_public filter if specified (undefined = show all)
      if (filters.is_public !== undefined) {
        // filters.is_public can be true (public), false (private), or null (unknown)
        if (filters.is_public === null) {
          // Show only courts with unknown access
          if (court.is_public !== null) return false;
        } else {
          // Show only courts with matching access
          if (court.is_public !== filters.is_public) return false;
        }
      }
      
      // Apply has_lights filter if specified (undefined = show all)
      if (filters.has_lights !== undefined) {
        // filters.has_lights can be true (has lights), false (no lights), or null (unknown)
        if (filters.has_lights === null) {
          // Show only courts with unknown lighting
          if (court.has_lights !== null) return false;
        } else {
          // Show only courts with matching lighting status
          if (court.has_lights !== filters.has_lights) return false;
        }
      }
      
      return true;
    });
  }, [courts, filters]);

  // Convert filtered courts to GeoJSON features for supercluster
  //takes the filtered courts and stores it in mappoints which is an array of objects
  const mapPoints = useMemo(() => {
    return filteredCourts.map(court => ({
      type: 'Feature' as const,
      properties: { 
        id: court.id,
        name: court.name,
        type: court.type,
        surface: court.surface,
        is_public: court.is_public,
        has_lights: court.has_lights,
        school: court.school,
        cluster_group_name: court.cluster_group_name
      },
      geometry: {
        type: 'Point' as const,
        coordinates: [court.lng, court.lat] // GeoJSON format: [longitude, latitude]
      }
    }));
  }, [filteredCourts]);

  // DEBUGGING: Comment out ALL clustering logic
  const [supercluster, setSupercluster] = useState<Supercluster | null>(null);

  // Initialize Supercluster when filtered courts change
  useEffect(() => {
    if (filteredCourts.length > 0) {
  // Initializing supercluster
      
      try {
        console.time('cluster-init');
        const initStartTime = performance.now();
        
        const cluster = new Supercluster({
          radius: 30,  // Reduced from 40 - points need to be closer together to cluster (moderately more declustered)
          maxZoom: 14,  // Reduced from 16 - stop clustering at zoom 14, individual points show from zoom 14+ (moderately earlier declustering)
          minZoom: 0,
          minPoints: 3  // Increased from 2 - need 3+ points to form a cluster (moderately less aggressive clustering)
        });
        
        // Loading points into supercluster
        
        cluster.load(mapPoints);
        
        const initEndTime = performance.now();
        const initDuration = initEndTime - initStartTime;
        console.timeEnd('cluster-init');
        
        // Supercluster initialized
        
        setSupercluster(cluster);
      } catch (error) {
        Sentry.captureException(error, {
          tags: { component: 'CourtsMap', action: 'supercluster_init' },
          extra: { mapPointsLength: mapPoints.length },
        });
        setSupercluster(null);
      }
    } else {
      setSupercluster(null);
    }
  }, [mapPoints]);

  // Debounce viewport changes to prevent excessive clustering recalculations
  useEffect(() => {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
    }
    
    // Viewport debounce started
    
    debounceTimer.current = setTimeout(() => {
      // Viewport debounced
      
      setDebouncedViewport(viewport);
    }, 200);
    
    return () => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
      }
    };
  }, [viewport]);

  // Helper function to create fallback points
  const createFallbackPoints = () => {
      return mapPoints.map((point, index) => ({
        ...point,
        id: `point-${index}`,
        properties: {
          ...point.properties,
          cluster: false,
          point_count: 1
        }
      }));
  };

  // Get clusters for current viewport (using debounced viewport)
  const clusters = useMemo(() => {
    
    if (!supercluster) return [];
    
    console.time('cluster-calc');
    
    const { bbox, widthMiles, heightMiles, degreesPerPixel } = calculateBoundingBox(debouncedViewport);

    // Bbox calculated
    
    try {
      const result = supercluster.getClusters(bbox, Math.floor(debouncedViewport.zoom));
      
      // Clusters calculated
      
      console.timeEnd('cluster-calc');
      
      return result;
    } catch (error) {
      Sentry.captureException(error, {
        tags: { component: 'CourtsMap', action: 'cluster_calculation' },
        extra: { viewport: debouncedViewport },
      });

      // Fallback: return individual points
      return createFallbackPoints();
    }
  }, [supercluster, debouncedViewport, mapPoints]);

  // Convert coverage areas to GeoJSON FeatureCollection
  const coverageGeoJSON = useMemo(() => {
    if (coverageAreas.length === 0) return null;

    return {
      type: 'FeatureCollection' as const,
      features: coverageAreas.map(area => ({
        type: 'Feature' as const,
        geometry: area.boundary,
        properties: {
          name: area.name,
          region: area.region,
          court_count: area.court_count
        }
      }))
    };
  }, [coverageAreas]);

  // Calculate coverage layer opacity and border width based on zoom level
  // Inverse scaling: MORE visible when zoomed out (lower zoom = higher opacity)
  // Zoom 5-6: Maximum visibility (50% opacity, 4px border)
  // Zoom 7-8: Medium visibility (35% opacity, 3px border)
  // Zoom 9-10: Fade out (transition zone)
  // Zoom 11+: Invisible (0)
  const coverageStyle = useMemo(() => {
    const zoom = viewport.zoom;

    if (zoom >= 11) return { opacity: 0, borderWidth: 0 }; // Invisible

    if (zoom <= 6) return { opacity: 0.5, borderWidth: 4 }; // Maximum visibility when far out

    if (zoom <= 8) {
      // Scale from 0.5 to 0.35 between zoom 6 and 8
      const t = (zoom - 6) / 2;
      return { opacity: 0.5 - (t * 0.15), borderWidth: 4 - Math.floor(t) };
    }

    // Fade from 0.35 to 0 between zoom 8 and 11
    const fadeT = (zoom - 8) / 3;
    return { opacity: 0.35 * (1 - fadeT), borderWidth: 3 * (1 - fadeT) };
  }, [viewport.zoom]);

  // Request user's location AFTER map loads
  useEffect(() => {
    // Wait for map to load before requesting geolocation
    if (!mapLoaded) {
      return;
    }
    
    if (hasRequestedLocation) {
      return;
    }
    
    setHasRequestedLocation(true);
    
    // Request geolocation permission
    if ('geolocation' in navigator) {
      console.log('Requesting user location...');
      
      navigator.geolocation.getCurrentPosition(
        // Success callback
        (position) => {
          const { latitude, longitude } = position.coords;
          console.log('✓ User location granted:', latitude, longitude);
          
          // Fly to user's location
          if (mapRef.current) {
            mapRef.current.flyTo({
              center: [longitude, latitude],
              zoom: 14,
              duration: 2000
            });
            Sentry.logger.info('Geolocation granted and map zoomed', { latitude, longitude });
          } else {
            // Map ref not ready — user granted location but zoom didn't happen
            Sentry.captureMessage('Geolocation granted but map ref not available', {
              level: 'warning',
              tags: { component: 'CourtsMap', action: 'geolocation_success' },
              extra: { mapLoaded, latitude, longitude },
            });
          }
          
          // Update viewport state
          setViewport({
            longitude,
            latitude,
            zoom: 14
          });
          
          // AUTO-SEARCH using geolocation coordinates directly (bypasses viewport state)
          // Pass explicit coordinates to avoid race condition with viewport state updates
          const geolocationViewport = {
            longitude,
            latitude,
            zoom: 14
          };
          
          setTimeout(() => {
            fetchCourtsForArea(geolocationViewport);
          }, 2200); // After fly animation completes
        },
        // Error callback
        (error) => {
          console.log('✗ Geolocation error:', {
            message: error.message,
            code: error.code,
            // Use error.code to differentiate geolocation errors:
            // - 1 = PERMISSION_DENIED (user denied location access)
            // - 2 = POSITION_UNAVAILABLE (couldn't determine position)
            // - 3 = TIMEOUT (operation timed out)
            // See: https://developer.mozilla.org/en-US/docs/Web/API/GeolocationPositionError
          });
          
          // Strategic toast strategy:
          if (error.code === 1) {
            // PERMISSION_DENIED - User actively blocked or previously denied
            // Show helpful info toast with instructions
            toast.info('Location access blocked', {
              description: 'You can enable location in your browser settings to auto-zoom to your area.',
              duration: 5000
            });
          } else if (error.code === 2) {
            // POSITION_UNAVAILABLE - Technical issue, not user's fault
            // Show error toast to acknowledge the problem
            toast.error('Unable to find your location', {
              description: 'Your device location is unavailable. Please search manually.',
              duration: 4000
            });
          }
          // TIMEOUT (code 3) - User hasn't responded yet, don't nag them
          // No toast shown - they can still decide or search manually
        },
        // Options
        {
          enableHighAccuracy: false, // Changed to false for faster response
          timeout: 10000,
          maximumAge: 0
        }
      );
    } else {
      console.log('Geolocation not supported by browser');
      // Don't show toast - just let user explore manually
    }
  }, [hasRequestedLocation, mapLoaded]);

  // Handle filter changes - filters are applied client-side to accumulated courts
  // No API call needed, just filter the existing courts state
  useEffect(() => {
    // Skip initial render to prevent double calls with initial useEffect
    const isInitialRender = courtCache.current.size === 0;
    if (isInitialRender) {
      return;
    }
    
    // Filters are applied via filteredCourts useMemo, no action needed here
  }, [filters.sport, filters.surface_type, filters.school, filters.is_public, filters.has_lights, courts.length, filteredCourts.length]);

  // Detect when user has moved to a new area requiring search (using debounced viewport to avoid excessive calculations)
  useEffect(() => {
    if (courtCache.current.size === 0) return; // Skip if no areas searched yet
    
    const { bbox } = calculateBoundingBox(debouncedViewport);
    const shouldSearch = shouldTriggerNewSearch(bbox);
    
    // Update needsNewSearch state
    onNeedsNewSearchChange(shouldSearch);
  }, [debouncedViewport.longitude, debouncedViewport.latitude, debouncedViewport.zoom]);


  const fetchCourtsForArea = async (explicitViewport?: { longitude: number; latitude: number; zoom: number }) => {
    // Prevent multiple simultaneous requests
    if (externalLoading) {
      return;
    }
    
    try {
      onLoadingChange(true);
      
      // Use explicit viewport if provided (e.g., from geolocation), otherwise use current viewport state
      const viewportToUse = explicitViewport || viewport;
      
      // Calculate bounding box from viewport
      const { bbox } = calculateBoundingBox(viewportToUse);
      const cacheKey = createCacheKey(bbox);
      
      // Check if this area has already been searched
      if (courtCache.current.has(cacheKey)) {
        console.log('Area already searched, using cache');
        onNeedsNewSearchChange(false);
        onLoadingChange(false);
        return;
      }
      
      // Check if zoom level allows searching
      if (viewportToUse.zoom <= 11) {
        console.log('Zoom too low for search:', viewportToUse.zoom);
        onLoadingChange(false);
        return;
      }
      
      // Manage cache size - evict oldest if at max
      if (courtCache.current.size >= MAX_CACHE_SIZE) {
        const oldestKey = cacheKeysOrder.current[0];
        if (oldestKey) {
          courtCache.current.delete(oldestKey);
          cacheKeysOrder.current.shift();
          
          const courtsToRemove = courtsByBbox.current[oldestKey] || [];
          const courtIdsToRemove = new Set(courtsToRemove.map((c: Court) => c.id));
          setCourts(prevCourts => prevCourts.filter(court => !courtIdsToRemove.has(court.id)));
          delete courtsByBbox.current[oldestKey];
          console.log('Cache evicted:', oldestKey, 'removed', courtsToRemove.length, 'courts');
        }
      }
      
      console.log('Fetching courts for bbox:', bbox, 'zoom:', viewportToUse.zoom);
      
      // Use API layer instead of direct fetch
      const courtsData = await searchCourts({
        bbox: bbox,
        zoom: viewportToUse.zoom
      });
      
      // Add bbox to cache
      courtCache.current.add(cacheKey);
      cacheKeysOrder.current.push(cacheKey);
      
      // Track which courts belong to this bbox (for eviction)
      courtsByBbox.current[cacheKey] = courtsData;
      
      // Add all courts to accumulated state
      setCourts(prevCourts => mergeCourts(prevCourts, courtsData));
      
      console.log('Fetched', courtsData.length, 'courts');
      
      // Show "no data" modal if no courts found (and this is the first search after getting user location)
      if (courtsData.length === 0 && courtCache.current.size === 1) {
        setIsNoDataModalOpen(true);
      }
      
      onNeedsNewSearchChange(false);
      
    } catch (err) {
      // CATCH at UI boundary - capture to Sentry with context
      Sentry.captureException(err, {
        tags: { component: 'CourtsMap', action: 'fetchCourtsForArea' },
        extra: {
          viewport: { lat: viewport.latitude, lng: viewport.longitude, zoom: viewport.zoom },
          filters: {
            sport: filters.sport,
            surface_type: filters.surface_type,
            is_public: filters.is_public,
            has_lights: filters.has_lights,
            school: filters.school,
          },
        }
      });
      
      // Handle specific error types
      if (err instanceof RateLimitError) {
        onRateLimitExceeded(err.retryAfter);
        return;
      }
      
      if (err instanceof NetworkError) {
        toast.error('Unable to load courts', {
          description: 'The server may be temporarily unavailable. Please try again.'
        });
      } else if (err instanceof APIError) {
        toast.error('Failed to load courts', {
          description: err.message
        });
      } else {
        console.error('Unexpected error fetching courts:', err);
      }
      
      onNeedsNewSearchChange(false);
    } finally {
      onLoadingChange(false);
    }
  };

  // Handle cluster clicks to show popup with cluster details
  const handleClusterClick = (cluster: any) => {
    const [lng, lat] = cluster.geometry.coordinates;
    
    if (cluster.properties.cluster && supercluster) {
      // It's a cluster - center and zoom in
      console.log('Cluster clicked:', cluster.properties.point_count, 'courts');
      if (mapRef.current) {
        mapRef.current.flyTo({
          center: [lng, lat],
          zoom: viewport.zoom + 2, // Zoom in by 2 levels
          duration: 1000 // 1 second smooth animation
        });
      }
    } else {
      // It's an individual court - center on it and show popup
      console.log('Court clicked:', cluster.properties.name);
      if (mapRef.current) {
        mapRef.current.flyTo({
          center: [lng, lat],
          zoom: viewport.zoom, // Keep current zoom level
          duration: 1000 // 1 second smooth animation
        });
      }
      
      // Convert to Court object and show popup
      const courtDetail = {
        id: cluster.properties.id || cluster.id,
        name: cluster.properties.name || 'Unknown Court',
        type: cluster.properties.type || 'unknown',
        lat: lat,
        lng: lng,
        surface: cluster.properties.surface || 'Unknown',
        is_public: cluster.properties.is_public,
        school: cluster.properties.school || false,
        cluster_group_name: cluster.properties.cluster_group_name || 'Unknown Group',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      setSelectedCluster(cluster);
    }
  };

  

  // Map style configuration based on current map type
  const mapStyle = useMemo(() => {
    const maptilerApiKey = process.env.NEXT_PUBLIC_MAPTILER_API_KEY;
    
    if (mapType === 'satellite' && maptilerApiKey) {
      // Maptiler satellite style
      const satelliteStyle = {
        version: 8 as const,
        sources: {
          'maptiler-satellite': {
            type: 'raster' as const,
            tiles: [`https://api.maptiler.com/maps/satellite/{z}/{x}/{y}.jpg?key=${maptilerApiKey}`],
            tileSize: 256,
            attribution: '© Maptiler © DigitalGlobe'
          }
        },
        layers: [
          {
            id: 'maptiler-satellite',
            type: 'raster' as const,
            source: 'maptiler-satellite'
          }
        ]
      };
      return satelliteStyle;
    }
    
    // Default OpenStreetMap style
    const streetStyle = {
      version: 8 as const,
      sources: {
        'osm': {
          type: 'raster' as const,
          tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
          tileSize: 256,
          attribution: '© OpenStreetMap contributors'
        }
      },
      layers: [
        {
          id: 'osm',
          type: 'raster' as const,
          source: 'osm'
        }
      ]
    };
    return streetStyle;
  }, [mapType]);

  // DEBUGGING: Don't unmount the map during loading - this was causing the flickering!
  // if (loading) {
  //   logEvent('map_loading_state', {
  //     state: 'loading'
  //   });
  //   
  //   return (
  //     <div className={`flex items-center justify-center h-96 bg-gray-100 rounded-lg ${className}`}>
  //       <div className="text-center">
  //         <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
  //         <p className="text-gray-600">Loading courts map...</p>
  //       </div>
  //     </div>
  //   );
  // }

  // Don't block map rendering on API errors - just show empty map
  // The map should always be visible, even without court data

  // Handle map type change
  const handleMapTypeChange = (newMapType: 'streets' | 'satellite') => {
    console.log('Map type changed to:', newMapType);
    setMapType(newMapType);
  };

  // Handle "Add Court" FAB click
  const handleAddCourtClick = () => {
    if (!user) {
      setIsAuthModalOpen(true);
      return;
    }
    setIsPlacementMode(true);
    setSelectedCluster(null);
  };

  // Handle map click during placement mode
  const handleMapClick = (evt: { lngLat: { lat: number; lng: number } }) => {
    if (!isPlacementMode) return;
    setPendingCourtLocation({ lat: evt.lngLat.lat, lng: evt.lngLat.lng });
    setIsPlacementMode(false);
    setIsCreateModalOpen(true);
  };

  // Handle court creation submission
  const handleCreateCourt = async (data: {
    cluster_group_name: string;
    name: string | null;
    type: string;
    lat: number;
    lng: number;
    surface: string;
    is_public: boolean;
    has_lights: boolean | null;
  }) => {
    try {
      const created = await createCourt({
        name: data.cluster_group_name,
        type: data.type,
        location: { lat: data.lat, lng: data.lng },
        surface: data.surface,
        is_public: data.is_public,
        has_lights: data.has_lights,
        court_name: data.name,
      });

      setCourts(prev => [...prev, { ...created, cluster_group_name: data.cluster_group_name, name: data.name ?? created.name }]);
      toast.success('Court added', { description: data.cluster_group_name });
      setIsCreateModalOpen(false);
      setPendingCourtLocation(null);

      // Fly to the new court so the user sees it appear
      if (mapRef.current) {
        mapRef.current.flyTo({
          center: [data.lng, data.lat],
          zoom: Math.max(viewport.zoom, 15),
          duration: 800,
        });
      }

      // Invalidate cache for current viewport and refetch so the court persists
      const { bbox } = calculateBoundingBox(viewport);
      const cacheKey = createCacheKey(bbox);
      if (courtCache.current.has(cacheKey)) {
        courtCache.current.delete(cacheKey);
        const orderIndex = cacheKeysOrder.current.indexOf(cacheKey);
        if (orderIndex > -1) cacheKeysOrder.current.splice(orderIndex, 1);
        delete courtsByBbox.current[cacheKey];
      }
      setTimeout(() => fetchCourtsForArea(), 500);

    } catch (err) {
      Sentry.captureException(err, {
        tags: { component: 'CourtsMap', action: 'handleCreateCourt' },
        extra: { lat: data.lat, lng: data.lng },
      });

      if (err instanceof AuthExpiredError) {
        toast.error('Session expired', { description: 'Please sign in again to continue.' });
        setIsCreateModalOpen(false);
        setPendingCourtLocation(null);
        await logout();
        router.push('/auth/login');
        return;
      }

      if (err instanceof NetworkError) {
        toast.error('Unable to connect', { description: 'The server may be temporarily unavailable.' });
      } else if (err instanceof APIError) {
        toast.error('Failed to add court', { description: err.message });
      } else {
        toast.error('Failed to add court', { description: 'Please try again.' });
      }

      // Re-throw so the modal's submit handler doesn't clear the form on failure.
      // The user-facing error has already been toasted above.
      throw err;
    }
  };

  // Handle edit button click
  const handleEditClick = (court: Court) => {
    if (!user) {
      setIsAuthModalOpen(true);
      return;
    }
    setEditingCourt(court);
    setIsEditModalOpen(true);
    setSelectedCluster(null); // Close popup when opening edit modal
  };

  // Handle admin delete
  const handleDeleteCourt = async (court: Court) => {
    const label = court.cluster_group_name || court.name || `Court #${court.id}`;
    if (!window.confirm(`Delete ${label}? This cannot be undone.`)) {
      return;
    }
    try {
      await deleteCourt(court.id);
      setCourts(prev => prev.filter(c => c.id !== court.id));
      setSelectedCluster(null);
      toast.success('Court deleted');
    } catch (err) {
      Sentry.captureException(err, {
        tags: { component: 'CourtsMap', action: 'handleDeleteCourt' },
        extra: { courtId: court.id },
      });
      if (err instanceof AuthExpiredError) {
        toast.error('Session expired', { description: 'Please sign in again.' });
        await logout();
        router.push('/auth/login');
        return;
      }
      if (err instanceof NetworkError) {
        toast.error('Unable to connect', { description: 'Please try again.' });
      } else if (err instanceof APIError) {
        toast.error('Delete failed', { description: err.message });
      } else {
        toast.error('Delete failed', { description: 'Please try again.' });
      }
    }
  };

  // Handle contributor deletion request
  const handleRequestDeletion = async (court: Court) => {
    const label = court.cluster_group_name || court.name || `Court #${court.id}`;
    if (!window.confirm(`Request deletion of ${label}? An admin will review this.`)) {
      return;
    }
    try {
      await requestCourtDeletion(court.id);
      setSelectedCluster(null);
      toast.success('Deletion request submitted', {
        description: 'An admin will review your request.',
      });
    } catch (err) {
      Sentry.captureException(err, {
        tags: { component: 'CourtsMap', action: 'handleRequestDeletion' },
        extra: { courtId: court.id },
      });
      if (err instanceof AuthExpiredError) {
        toast.error('Session expired', { description: 'Please sign in again.' });
        await logout();
        router.push('/auth/login');
        return;
      }
      if (err instanceof NetworkError) {
        toast.error('Unable to connect', { description: 'Please try again.' });
      } else if (err instanceof APIError) {
        toast.error('Request failed', { description: err.message });
      } else {
        toast.error('Request failed', { description: 'Please try again.' });
      }
    }
  };

  // Handle save from edit modal
  const handleSaveCourt = async (updatedCourt: Court) => {
    try {
      // Build update payload
      const updateData: {
        name: string | null;
        type: string;
        surface: string;
        is_public: boolean | null;
        has_lights: boolean | null;
        school: boolean;
        cluster_fields?: { cluster_group_name?: string | null };
      } = {
        name: updatedCourt.name,
        type: updatedCourt.type,
        surface: updatedCourt.surface,
        is_public: updatedCourt.is_public,
        has_lights: updatedCourt.has_lights,
        school: updatedCourt.school
      };

      // Track previous vs next cluster name
      const nextClusterName = updatedCourt.cluster_group_name ?? null;
      let previousClusterName: string | null = null;
      
      if (editingCourt && editingCourt.id === updatedCourt.id) {
        previousClusterName = editingCourt.cluster_group_name ?? null;
      } else {
        const currentCourt = courts.find(c => c.id === updatedCourt.id);
        previousClusterName = currentCourt?.cluster_group_name ?? null;
      }

      // Only send cluster_fields if the cluster name actually changed
      if (previousClusterName !== nextClusterName) {
        updateData.cluster_fields = { cluster_group_name: nextClusterName };
      }
      
      // Use API layer
      const serverUpdatedCourt = await updateCourt(updatedCourt.id, updateData);
      
      console.log('Court updated:', serverUpdatedCourt.id, serverUpdatedCourt.name);
      
      toast.success('Court updated', {
        description: serverUpdatedCourt.name || 'Changes saved successfully'
      });

      // IMMEDIATELY update local state with fresh server data
      setCourts(prevCourts => 
        prevCourts.map(court => 
          court.id === serverUpdatedCourt.id ? serverUpdatedCourt : court
        )
      );

      // Clear current viewport's cache and re-fetch for consistency
      const { bbox } = calculateBoundingBox(viewport);
      const cacheKey = createCacheKey(bbox);
      
      if (courtCache.current.has(cacheKey)) {
        courtCache.current.delete(cacheKey);
        const orderIndex = cacheKeysOrder.current.indexOf(cacheKey);
        if (orderIndex > -1) {
          cacheKeysOrder.current.splice(orderIndex, 1);
        }
        delete courtsByBbox.current[cacheKey];
      }
      
      // Re-fetch fresh data in background for cache consistency
      setTimeout(() => {
        fetchCourtsForArea();
      }, 100);
      
    } catch (err) {
      // CATCH at UI boundary - capture to Sentry with context
      Sentry.captureException(err, {
        tags: { component: 'CourtsMap', action: 'handleSaveCourt' },
        extra: { courtId: updatedCourt.id }
      });

      // Session expired: clear auth, close modal, send user to login.
      // Checked before the generic APIError branch since AuthExpiredError extends APIError.
      if (err instanceof AuthExpiredError) {
        toast.error('Session expired', {
          description: 'Please sign in again to continue editing.'
        });
        setIsEditModalOpen(false);
        setEditingCourt(null);
        await logout();
        router.push('/auth/login');
        return;
      }

      // User-friendly error messages based on exception type
      if (err instanceof NetworkError) {
        toast.error('Unable to connect', {
          description: 'The server may be temporarily unavailable. Please try again.'
        });
      } else if (err instanceof APIError) {
        if (err.code === 'COURT_NOT_FOUND') {
          toast.error('Court not found', {
            description: 'This court no longer exists.'
          });
        } else if (err.code === 'VALIDATION_ERROR') {
          toast.error('Validation error', {
            description: err.message
          });
        } else {
          toast.error('Update failed', {
            description: err.message
          });
        }
      } else {
        toast.error('Update failed', {
          description: 'Please try again.'
        });
      }
      
      console.error('Failed to update court:', err);
    }
  };

  // Map rendering complete

  return (
    <div className={`relative w-full h-full ${className}`}>
      {/* Loading Overlay - Only show when loading, don't unmount map */}
      {externalLoading && (
        <div className="absolute inset-0 bg-white/80 backdrop-blur-sm z-20 flex items-center justify-center">
          <div className="text-center">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
            <p className="text-gray-600 font-medium">Searching courts...</p>
                </div>
        </div>
      )}

      {/* Placement Mode Banner */}
      {isPlacementMode && (
        <div className="absolute top-4 left-1/2 transform -translate-x-1/2 z-20 flex items-center gap-3 bg-blue-600 text-white px-4 py-2 rounded-lg shadow-lg">
          <span className="text-sm font-medium">Click the map to place your court</span>
          <button
            onClick={() => setIsPlacementMode(false)}
            className="text-blue-200 hover:text-white text-sm underline"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Add Court FAB - Bottom Right above map type toggle */}
      {!isPlacementMode && (
        <button
          onClick={handleAddCourtClick}
          className="absolute bottom-20 right-4 z-10 flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-full shadow-lg transition-colors"
          title={user ? 'Add a new court' : 'Sign in to add a court'}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          Add Court
        </button>
      )}

      {/* Refresh Button Overlay - Centered */}
      <div className="absolute top-4 left-1/2 transform -translate-x-1/2 z-10">
        <button
          onClick={() => fetchCourtsForArea()}
          disabled={viewport.zoom <= 11}
          className={`px-4 py-2 rounded-lg font-medium transition-all duration-200 flex items-center gap-2 shadow-lg ${
            viewport.zoom <= 11
              ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
              : externalLoading
              ? 'bg-blue-100 text-blue-600 cursor-wait'
              : externalNeedsNewSearch
              ? 'bg-orange-500 hover:bg-orange-600 text-white shadow-md hover:shadow-lg animate-pulse'
              : 'bg-gray-400 hover:bg-gray-500 text-white shadow-md hover:shadow-lg'
          }`}
          title={externalNeedsNewSearch ? "New area detected - click to search this location" : "Filters auto-update, but you can manually refresh if needed"}
        >
          {externalLoading ? (
            <div className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
          ) : externalNeedsNewSearch ? (
            <>
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              Search Area
            </>
          ) : (
            <>
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              Search Area
            </>
          )}
        </button>
      </div>

      <Map
        ref={mapRef}
        initialViewState={initialViewState}
        onMove={evt => setViewport(evt.viewState)}
        onLoad={() => {
          // Map loaded
          setMapLoaded(true);
        }}
        onError={(error) => {
          // Map error occurred
        }}
        onClick={handleMapClick}
        style={{ width: '100%', height: '100%', cursor: isPlacementMode ? 'crosshair' : 'grab' }}
        mapStyle={mapStyle}
        attributionControl={false}
        logoPosition="bottom-left"
      >
        {/* Coverage Areas Layer - shows regions with data */}
        {mapLoaded && coverageGeoJSON && coverageStyle.opacity > 0 && (
          <Source id="coverage" type="geojson" data={coverageGeoJSON}>
            <Layer
              id="coverage-fill"
              type="fill"
              paint={{
                'fill-color': '#f97316', // Bright orange (orange-500)
                'fill-opacity': coverageStyle.opacity
              }}
            />
            <Layer
              id="coverage-outline"
              type="line"
              paint={{
                'line-color': '#ea580c', // Darker orange (orange-600)
                'line-width': coverageStyle.borderWidth,
                'line-opacity': Math.min(coverageStyle.opacity * 1.5, 0.8)
              }}
            />
          </Source>
        )}

        {mapLoaded && clusters && clusters.map((cluster, index) => {
          const isCluster = cluster.properties.cluster;
          const pointCount = cluster.properties.point_count || 1;
          const displayName = isCluster 
            ? `${pointCount} courts`
            : cluster.properties.name;
            
          const markerSize = isCluster ? 40 : 30;
          
          // Create a unique key using coordinates and index as fallback
          const uniqueKey = cluster.id || `cluster-${cluster.geometry.coordinates[0]}-${cluster.geometry.coordinates[1]}-${index}`;
          
          return (
            <Marker
              key={uniqueKey}
              longitude={cluster.geometry.coordinates[0]}
              latitude={cluster.geometry.coordinates[1]}
              onClick={(e) => {
                // Stop the click from bubbling to the map's onClick. Otherwise in
                // placement mode, clicking an existing marker would also drop a new
                // court at that location (maplibre attaches map click to the canvas
                // container, which contains marker DOM elements).
                e.originalEvent.stopPropagation();
                handleClusterClick(cluster);
              }}
            >
              <div
                className="cursor-pointer transform hover:scale-110 transition-transform"
                style={{
                  background: isCluster ? '#ff6b6b' : '#feca57',
                  borderRadius: '50%',
                  width: `${markerSize}px`,
                  height: `${markerSize}px`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: isCluster ? '14px' : '16px',
                  fontWeight: isCluster ? 'bold' : 'normal',
                  color: 'white',
                  border: '2px solid white',
                  boxShadow: '0 2px 4px rgba(0,0,0,0.3)'
                }}
                title={displayName}
              >
                {isCluster ? pointCount : getSportIcon(cluster.properties.type)}
              </div>
            </Marker>
          );
        })}

        {mapLoaded && selectedCluster && !selectedCluster.properties.cluster && (
          <Popup
            key={`popup-${selectedCluster.id}`}
            longitude={selectedCluster.geometry.coordinates[0]}
            latitude={selectedCluster.geometry.coordinates[1]}
            onClose={() => {
              setSelectedCluster(null);
            }}
            closeButton={true}
            closeOnClick={false}
            anchor="bottom"
          >
            <div className="p-3 min-w-[300px] max-w-[400px]">
              <h3 className="font-semibold text-lg mb-1">
                {selectedCluster.properties.cluster_group_name}
              </h3>
              
              {/* Show individual court name if available */}
              {selectedCluster.properties.name && selectedCluster.properties.name !== selectedCluster.properties.cluster_group_name && (
                <p className="text-sm text-gray-600 mb-2 font-medium">
                  {selectedCluster.properties.name}
                </p>
              )}
              
              <div className="space-y-2 text-sm mb-3">
                <p><span className="font-medium">Type:</span> {selectedCluster.properties.type}</p>
                <p><span className="font-medium">Surface:</span> {selectedCluster.properties.surface}</p>
                <p><span className="font-medium">Public:</span> {selectedCluster.properties.is_public === true ? 'Yes' : selectedCluster.properties.is_public === false ? 'No' : 'Unknown'}</p>
                <p><span className="font-medium">Lights:</span> {selectedCluster.properties.has_lights === true ? 'Yes' : selectedCluster.properties.has_lights === false ? 'No' : 'Unknown'}</p>
                <p><span className="font-medium">School:</span> {selectedCluster.properties.school ? 'Yes' : 'No'}</p>
              </div>
              
              {(() => {
                const courtDetail: Court = {
                  id: selectedCluster.properties.id || selectedCluster.id,
                  name: selectedCluster.properties.name || 'Unknown Court',
                  type: selectedCluster.properties.type || 'unknown',
                  lat: selectedCluster.geometry.coordinates[1],
                  lng: selectedCluster.geometry.coordinates[0],
                  surface: selectedCluster.properties.surface || 'Unknown',
                  is_public: selectedCluster.properties.is_public ?? null,
                  has_lights: selectedCluster.properties.has_lights ?? null,
                  school: selectedCluster.properties.school || false,
                  cluster_group_name: selectedCluster.properties.cluster_group_name || 'Unknown Group',
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString()
                };
                return (
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleEditClick(courtDetail)}
                      className="flex-1 flex items-center justify-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition-colors"
                    >
                      {!user && <Lock className="h-3.5 w-3.5" />}
                      Edit Court
                    </button>
                    {user && user.role === 'admin' && (
                      <button
                        onClick={() => handleDeleteCourt(courtDetail)}
                        className="px-3 py-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors"
                        title="Delete court"
                      >
                        Delete
                      </button>
                    )}
                    {user && user.role !== 'admin' && (
                      <button
                        onClick={() => handleRequestDeletion(courtDetail)}
                        className="px-3 py-2 border border-red-300 hover:bg-red-50 text-red-600 text-sm font-medium rounded-lg transition-colors"
                        title="Request deletion"
                      >
                        Request Delete
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>
          </Popup>
        )}
      </Map>

      {/* Coverage Legend - Bottom Left */}
      {coverageStyle.opacity > 0 && (
        <div className="absolute bottom-4 left-4 bg-white rounded-lg shadow-lg px-3 py-2 text-sm z-10">
          <div className="flex items-center gap-2">
            <div className="w-4 h-4 rounded" style={{ backgroundColor: '#f97316', opacity: 0.6 }}></div>
            <span className="font-medium text-gray-700">Coverage Area</span>
          </div>
        </div>
      )}

      {/* Map Type Toggle - Bottom Right */}
      <MapTypeToggle
        currentMapType={mapType}
        onMapTypeChange={handleMapTypeChange}
      />

      {/* Edit Court Modal */}
      <EditCourtModal
        isOpen={isEditModalOpen}
        onClose={() => {
          setIsEditModalOpen(false);
          setEditingCourt(null);
        }}
        court={editingCourt}
        onSave={handleSaveCourt}
        availableSports={availableSports}
        availableSurfaces={availableSurfaces}
      />

      {/* Create Court Modal */}
      <CreateCourtModal
        isOpen={isCreateModalOpen}
        onClose={() => {
          setIsCreateModalOpen(false);
          setPendingCourtLocation(null);
        }}
        lat={pendingCourtLocation?.lat ?? null}
        lng={pendingCourtLocation?.lng ?? null}
        onCreated={handleCreateCourt}
        availableSports={availableSports}
        availableSurfaces={availableSurfaces}
      />

      {/* No Data Modal */}
      <NoDataModal
        isOpen={isNoDataModalOpen}
        onClose={() => setIsNoDataModalOpen(false)}
      />

      {/* Auth Required Modal */}
      <AuthRequiredModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
      />
    </div>
  );
}


