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
import {
  boundsToBbox,
  canSearchAtZoom,
  needsNewSearch as visibleAreaNeedsSearch,
  padBbox,
  MIN_SEARCH_ZOOM,
  type Bbox
} from '@/lib/map/searchArea';

function courtWriteErrorDescription(code: string, fallback: string): string {
  switch (code) {
    case 'DUPLICATE_COURT':
      return 'A court of this sport already exists nearby.';
    case 'OUTSIDE_COVERAGE':
      return 'This location is outside the supported coverage area.';
    case 'VALIDATION_ERROR':
    case 'MISSING_FIELDS':
    case 'INVALID_COORDINATES':
      return 'Please check the court details and try again.';
    case 'DUPLICATE_DELETION_REQUEST':
      return 'You already requested deletion of this court.';
    case 'RATE_LIMIT_EXCEEDED':
      return 'Too many requests. Please try again later.';
    case 'SERVICE_UNAVAILABLE':
    case 'EMAIL_NOT_CONFIGURED':
      return 'Could not send the deletion request. Please try again later.';
    case 'COURT_NOT_FOUND':
      return 'This court no longer exists.';
    default:
      return fallback;
  }
}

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
  const [debouncedView, setDebouncedView] = useState<{ bbox: Bbox | null; zoom: number }>({
    bbox: null,
    zoom: externalViewport.zoom
  });
  const [coverageAreas, setCoverageAreas] = useState<CoverageArea[]>([]);
  const [isNoDataModalOpen, setIsNoDataModalOpen] = useState(false);
  const [hasRequestedLocation, setHasRequestedLocation] = useState(false);

  const mapRef = useRef<MapRef | null>(null);
  const debounceTimer = useRef<NodeJS.Timeout | null>(null);
  // A ref, not the `loading` prop, so a second click in the same render can't start a duplicate request
  const searchInFlight = useRef(false);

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
  
  // Areas searched so far, oldest first. Courts stay on the map while any remaining area returned them.
  const searchedAreas = useRef<{ bbox: Bbox; courtIds: Set<number> }[]>([]);
  const MAX_SEARCHED_AREAS = 10;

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
      const map = mapRef.current;
      setDebouncedView({
        bbox: map ? boundsToBbox(map.getBounds()) : null,
        zoom: viewport.zoom
      });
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
    
    // Padded so markers just off-screen are already rendered when the user pans
    const bbox: Bbox = debouncedView.bbox ? padBbox(debouncedView.bbox, 0.25) : [-180, -85, 180, 85];
    
    try {
      const result = supercluster.getClusters(bbox, Math.floor(debouncedView.zoom));
      
      // Clusters calculated
      
      console.timeEnd('cluster-calc');
      
      return result;
    } catch (error) {
      Sentry.captureException(error, {
        tags: { component: 'CourtsMap', action: 'cluster_calculation' },
        extra: { view: debouncedView },
      });

      // Fallback: return individual points
      return createFallbackPoints();
    }
  }, [supercluster, debouncedView, mapPoints]);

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
          
          // Fly to user's location, then search wherever the map ends up
          // (the user may pan or zoom during the animation, which ends it early)
          if (mapRef.current) {
            mapRef.current.once('moveend', () => {
              fetchCourtsForArea();
            });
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

  const searchedBboxes = () => searchedAreas.current.map(area => area.bbox);

  const refreshNeedsNewSearch = () => {
    const map = mapRef.current;
    if (!map) return;
    onNeedsNewSearchChange(
      visibleAreaNeedsSearch(boundsToBbox(map.getBounds()), map.getZoom(), searchedBboxes())
    );
  };

  // Re-evaluate once the map settles (debounced) so the button doesn't flicker mid-pan
  useEffect(() => {
    if (!debouncedView.bbox) return;
    onNeedsNewSearchChange(
      visibleAreaNeedsSearch(debouncedView.bbox, debouncedView.zoom, searchedBboxes())
    );
  }, [debouncedView]);

  const recordSearchedArea = (bbox: Bbox, courtsData: Court[]) => {
    const areas = searchedAreas.current;
    areas.push({ bbox, courtIds: new Set(courtsData.map(court => court.id)) });
    const evicted = areas.length > MAX_SEARCHED_AREAS ? areas.shift() : undefined;
    const remaining = [...areas];

    setCourts(prevCourts => {
      const merged = mergeCourts(prevCourts, courtsData);
      if (!evicted) return merged;
      // Keep evicted courts that a newer search also returned, so they don't vanish from view
      return merged.filter(court =>
        !evicted.courtIds.has(court.id) || remaining.some(area => area.courtIds.has(court.id))
      );
    });
  };

  // Searches exactly what is on screen. Only the Search Area button and the one initial
  // geolocation search call this; zooming and panning never search on their own.
  // Reads the map and refs rather than React state, because the initial search runs
  // from a map event callback created in an earlier render.
  const fetchCourtsForArea = async () => {
    const map = mapRef.current;
    if (!map || searchInFlight.current) return;

    const zoom = map.getZoom();
    if (!canSearchAtZoom(zoom)) return;

    const bbox = boundsToBbox(map.getBounds());
    searchInFlight.current = true;
    onLoadingChange(true);

    try {
      const courtsData = await searchCourts({ bbox, zoom });
      recordSearchedArea(bbox, courtsData);

      if (courtsData.length === 0) {
        setIsNoDataModalOpen(true);
      }
    } catch (err) {
      // CATCH at UI boundary - capture to Sentry with context
      Sentry.captureException(err, {
        tags: { component: 'CourtsMap', action: 'fetchCourtsForArea' },
        extra: { bbox, zoom }
      });

      if (err instanceof RateLimitError) {
        onRateLimitExceeded(err.retryAfter);
      } else if (err instanceof NetworkError) {
        toast.error('Unable to load courts', {
          description: 'The server may be temporarily unavailable. Please try again.'
        });
      } else if (err instanceof APIError) {
        toast.error('Failed to load courts', {
          description: err.message
        });
      } else {
        console.error('Unexpected error fetching courts:', err);
        toast.error('Failed to load courts', {
          description: 'Something went wrong. Please try again.'
        });
      }
    } finally {
      searchInFlight.current = false;
      onLoadingChange(false);
      // A failed search leaves the area unsearched, so the button stays highlighted for a retry
      refreshNeedsNewSearch();
    }
  };

  const ZOOM_OUT_STEP = 2;
  const canZoomOut = viewport.zoom > MIN_SEARCH_ZOOM + 1;

  // Zoom only: searching stays manual via the Search Area button, which highlights once the wider view is unsearched
  const handleZoomOut = () => {
    setIsNoDataModalOpen(false);
    const map = mapRef.current;
    if (!map) return;
    map.easeTo({ zoom: Math.max(map.getZoom() - ZOOM_OUT_STEP, MIN_SEARCH_ZOOM + 0.5), duration: 800 });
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

      // Update the map from the create response. Searching stays manual.
      setCourts(prev => mergeCourts(prev, [created]));
      toast.success('Court added', { description: created.cluster_group_name || data.cluster_group_name });
      setIsCreateModalOpen(false);
      setPendingCourtLocation(null);

      // Fly to the new court so the user sees it appear
      if (mapRef.current) {
        mapRef.current.flyTo({
          center: [created.lng, created.lat],
          zoom: Math.max(viewport.zoom, 15),
          duration: 800,
        });
      }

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

      if (err instanceof RateLimitError) {
        toast.error('Too many requests', { description: 'Please wait and try adding the court again.' });
      } else if (err instanceof NetworkError) {
        toast.error('Unable to connect', { description: 'The server may be temporarily unavailable.' });
      } else if (err instanceof APIError) {
        toast.error('Failed to add court', { description: courtWriteErrorDescription(err.code, 'Please check the court details and try again.') });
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
    if (!window.confirm(`Delete ${label}? It will be hidden from the map.`)) {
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
        toast.error('Delete failed', { description: courtWriteErrorDescription(err.code, 'Please try again.') });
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
      if (err instanceof RateLimitError) {
        toast.error('Too many requests', { description: 'Please wait and try the deletion request again.' });
      } else if (err instanceof NetworkError) {
        toast.error('Unable to connect', { description: 'Please try again.' });
      } else if (err instanceof APIError) {
        toast.error('Request failed', { description: courtWriteErrorDescription(err.code, 'Could not send the deletion request. Please try again later.') });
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

  const canSearchHere = canSearchAtZoom(viewport.zoom);
  const searchIcon = (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
    </svg>
  );

  return (
    <div className={`relative w-full h-full ${className}`}>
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

      {/* Search Area Button - Centered. Loading state lives here so the map stays visible and pannable. */}
      <div className="absolute top-4 left-1/2 transform -translate-x-1/2 z-10">
        <button
          onClick={() => fetchCourtsForArea()}
          disabled={!canSearchHere || externalLoading}
          aria-busy={externalLoading}
          className={`px-4 py-2 rounded-lg font-medium transition-colors duration-200 flex items-center gap-2 shadow-lg ${
            !canSearchHere
              ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
              : externalLoading
              ? 'bg-blue-100 text-blue-600 cursor-wait'
              : externalNeedsNewSearch
              ? 'bg-orange-500 hover:bg-orange-600 text-white shadow-md hover:shadow-lg animate-pulse'
              : 'bg-gray-400 hover:bg-gray-500 text-white shadow-md hover:shadow-lg'
          }`}
          title={
            !canSearchHere
              ? 'Zoom in to search for courts'
              : externalNeedsNewSearch
              ? 'New area detected - click to search this location'
              : 'Search the visible map area again'
          }
        >
          {externalLoading ? (
            <>
              <div className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
              Searching...
            </>
          ) : !canSearchHere ? (
            <>
              {searchIcon}
              Zoom in to search
            </>
          ) : (
            <>
              {searchIcon}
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

      {/* No Data Modal - shown whenever a search-area query returns zero courts */}
      <NoDataModal
        isOpen={isNoDataModalOpen}
        onClose={() => setIsNoDataModalOpen(false)}
        onZoomOut={canZoomOut ? handleZoomOut : undefined}
      />

      {/* Auth Required Modal */}
      <AuthRequiredModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
      />
    </div>
  );
}


