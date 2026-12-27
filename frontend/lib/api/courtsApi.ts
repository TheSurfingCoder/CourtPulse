/**
 * Courts API Layer
 * 
 * This is the NETWORK BOUNDARY - all fetch errors get:
 * 1. Transformed into typed exceptions
 * 2. Logged with correlation IDs
 * 
 * UI components catch these exceptions and display user-friendly messages.
 */

import * as Sentry from '@sentry/nextjs';
import { NetworkError, APIError, RateLimitError, parseAPIError } from './exceptions';
import { getStoredToken } from '../auth/storage';

// Types
export interface Court {
  id: number;
  name: string | null;
  type: string;
  lat: number;
  lng: number;
  surface: string;
  is_public: boolean | null;
  has_lights: boolean | null;
  school: boolean;
  cluster_group_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface SearchFilters {
  bbox: [number, number, number, number];
  zoom: number;
  sport?: string;
  surface_type?: string;
  is_public?: boolean;
  has_lights?: boolean;
}

export interface CourtsMetadata {
  sports: string[];
  surfaceTypes: string[];
  surfacesBySport: Record<string, string[]>;
}

export interface CoverageArea {
  id: number;
  name: string;
  region: string;
  boundary: {
    type: 'Polygon';
    coordinates: number[][][];
  };
  court_count: number;
  last_updated: string;
  created_at: string;
}

// API configuration
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5001';

/**
 * Search courts within a viewport
 * Sentry handles distributed tracing via sentry-trace/baggage headers automatically
 */
export async function searchCourts(filters: SearchFilters): Promise<Court[]> {
  // Custom span: the auto-instrumented fetch span only knows the HTTP URL.
  // This span wraps the full operation (URL build → fetch → parse) with business
  // context, and sets result_count after the response so you can filter traces
  // like "show me searches with 0 results" in Sentry Performance.
  return Sentry.startSpan(
    {
      name: 'courts.search',
      op: 'function',
      attributes: {
        sport: filters.sport ?? 'any',
        zoom: String(Math.floor(filters.zoom)),
      },
    },
    async (span) => {
      try {
        const queryParams = new URLSearchParams({
          zoom: filters.zoom.toString(),
          bbox: filters.bbox.join(',')
        });

        if (filters.sport) queryParams.set('sport', filters.sport);
        if (filters.surface_type) queryParams.set('surface_type', filters.surface_type);
        if (filters.is_public !== undefined) queryParams.set('is_public', String(filters.is_public));
        if (filters.has_lights !== undefined) queryParams.set('has_lights', String(filters.has_lights));

        const response = await fetch(`${API_URL}/api/courts/search?${queryParams.toString()}`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json'
          },
          mode: 'cors',
          credentials: 'omit'
        });

        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          const retryAfter = response.headers.get('Retry-After') || undefined;
          throw parseAPIError(response.status, data, retryAfter);
        }

        const result = await response.json();

        if (!result.success || !Array.isArray(result.data)) {
          throw new APIError(result.error || 'Invalid response format', result.code || 'INVALID_RESPONSE', 500);
        }

        span.setAttribute('result_count', result.data.length);
        return result.data as Court[];

      } catch (error) {
        // Re-throw API errors as-is
        if (error instanceof APIError) {
          throw error;
        }

        // Transform network errors (offline, timeout, DNS failure)
        if (error instanceof TypeError && error.message.includes('fetch')) {
          throw new NetworkError('Unable to connect to server. Please check your internet connection.');
        }

        // Unknown errors
        console.error('Unexpected error in searchCourts:', error);
        throw new NetworkError('An unexpected error occurred while searching courts');
      }
    }
  );
}

/**
 * Get court by ID
 */
export async function getCourtById(id: number): Promise<Court> {
  try {
    const response = await fetch(`${API_URL}/api/courts/${id}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw parseAPIError(response.status, data);
    }

    const result = await response.json();
    
    if (!result.success || !result.data) {
      throw new APIError(result.error || 'Invalid response format', result.code || 'INVALID_RESPONSE', 500);
    }

    return result.data;
    
  } catch (error) {
    if (error instanceof APIError) throw error;
    if (error instanceof TypeError) {
      throw new NetworkError('Unable to connect to server.');
    }
    throw new NetworkError('An unexpected error occurred');
  }
}

/**
 * Update court
 */
export async function updateCourt(
  id: number, 
  data: Partial<Court> & { cluster_fields?: { cluster_group_name?: string | null } }
): Promise<Court> {
  try {
    const token = getStoredToken();
    const response = await fetch(`${API_URL}/api/courts/${id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(data)
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw parseAPIError(response.status, errorData);
    }

    const result = await response.json();
    
    if (!result.success || !result.data) {
      throw new APIError(result.error || 'Invalid response format', result.code || 'INVALID_RESPONSE', 500);
    }

    return result.data;
    
  } catch (error) {
    if (error instanceof APIError) throw error;
    if (error instanceof TypeError) {
      throw new NetworkError('Unable to connect to server.');
    }
    throw new NetworkError('An unexpected error occurred while updating court');
  }
}

/**
 * Delete a court (admin only)
 */
export async function deleteCourt(id: number): Promise<void> {
  try {
    const token = getStoredToken();
    const response = await fetch(`${API_URL}/api/courts/${id}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw parseAPIError(response.status, errorData);
    }
  } catch (error) {
    if (error instanceof APIError) throw error;
    if (error instanceof TypeError && error.message.includes('fetch')) {
      throw new NetworkError('Unable to connect to server.');
    }
    throw new NetworkError('An unexpected error occurred while deleting the court');
  }
}

/**
 * Request deletion of a court (contributor flow — emails admin)
 */
export async function requestCourtDeletion(id: number, reason?: string): Promise<void> {
  try {
    const token = getStoredToken();
    const response = await fetch(`${API_URL}/api/courts/${id}/deletion-request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ reason: reason || null }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw parseAPIError(response.status, errorData);
    }
  } catch (error) {
    if (error instanceof APIError) throw error;
    if (error instanceof TypeError && error.message.includes('fetch')) {
      throw new NetworkError('Unable to connect to server.');
    }
    throw new NetworkError('An unexpected error occurred while submitting the deletion request');
  }
}

/**
 * Create a new court (requires auth token)
 */
export async function createCourt(data: {
  name: string;
  type: string;
  location: { lat: number; lng: number };
  surface?: string;
  is_public?: boolean;
  has_lights?: boolean | null;
  court_name?: string | null;
}): Promise<Court> {
  try {
    const token = getStoredToken();
    const response = await fetch(`${API_URL}/api/courts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(data),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw parseAPIError(response.status, errorData);
    }

    const result = await response.json();

    if (!result.success || !result.data) {
      throw new APIError(result.error || 'Invalid response format', result.code || 'INVALID_RESPONSE', 500);
    }

    return result.data as Court;

  } catch (error) {
    if (error instanceof APIError) throw error;
    if (error instanceof TypeError && error.message.includes('fetch')) {
      throw new NetworkError('Unable to connect to server. Please check your internet connection.');
    }
    throw new NetworkError('An unexpected error occurred while creating the court');
  }
}

/**
 * Get courts metadata (available sports and surface types)
 */
export async function getMetadata(): Promise<CourtsMetadata> {
  try {
    const response = await fetch(`${API_URL}/api/courts/metadata`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw parseAPIError(response.status, data);
    }

    const result = await response.json();
    
    if (!result.success || !result.data) {
      throw new APIError(result.error || 'Invalid response format', result.code || 'INVALID_RESPONSE', 500);
    }

    return result.data;
    
  } catch (error) {
    if (error instanceof APIError) throw error;
    if (error instanceof TypeError) {
      throw new NetworkError('Unable to connect to server.');
    }
    throw new NetworkError('An unexpected error occurred while fetching metadata');
  }
}

/**
 * Get coverage areas (regions where court data is available)
 */
export async function getCoverageAreas(region?: string): Promise<CoverageArea[]> {
  try {
    const url = region
      ? `${API_URL}/api/courts/coverage?region=${encodeURIComponent(region)}`
      : `${API_URL}/api/courts/coverage`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json'
      },
      mode: 'cors',
      credentials: 'omit'
    });

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw parseAPIError(response.status, data);
    }

    const result = await response.json();

    if (!result.success || !Array.isArray(result.data)) {
      throw new APIError(result.error || 'Invalid response format', result.code || 'INVALID_RESPONSE', 500);
    }

    return result.data;

  } catch (error) {
    if (error instanceof APIError) throw error;
    if (error instanceof TypeError) {
      throw new NetworkError('Unable to connect to server.');
    }
    throw new NetworkError('An unexpected error occurred while fetching coverage areas');
  }
}

// Re-export exceptions for UI components
export { NetworkError, APIError, RateLimitError, getErrorMessage, assertNever } from './exceptions';
export type { FrontendError } from './exceptions';

