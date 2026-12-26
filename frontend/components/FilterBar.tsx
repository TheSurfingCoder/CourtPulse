'use client';

import React, { useState, useEffect, useRef } from 'react';
import { ChevronDown, SlidersIcon } from 'lucide-react';
import { formatSportLabel, formatSurfaceLabel } from '@/lib/filterLabels';

type DropdownId = 'sports' | 'surfaces' | 'location' | 'access' | 'lights';

interface FilterBarProps {
  filters: {
    sport: string[];
    surface_type: string[];
    school: boolean | undefined;
    is_public: boolean | null | undefined; // true = public, false = private, null = unknown, undefined = all
    has_lights: boolean | null | undefined; // true = has lights, false = no lights, null = unknown, undefined = all
  };
  setFilters: (filters: {
    sport: string[];
    surface_type: string[];
    school: boolean | undefined;
    is_public: boolean | null | undefined;
    has_lights: boolean | null | undefined;
  }) => void;
  availableSports: string[];
  availableSurfaces: string[];
}

export default function FilterBar({
  filters,
  setFilters,
  availableSports,
  availableSurfaces
}: FilterBarProps) {
  const [openDropdown, setOpenDropdown] = useState<DropdownId | null>(null);

  const sportsDropdownRef = useRef<HTMLDivElement>(null);
  const surfacesDropdownRef = useRef<HTMLDivElement>(null);
  const locationDropdownRef = useRef<HTMLDivElement>(null);
  const accessDropdownRef = useRef<HTMLDivElement>(null);
  const lightsDropdownRef = useRef<HTMLDivElement>(null);

  const isSportsDropdownOpen = openDropdown === 'sports';
  const isSurfacesDropdownOpen = openDropdown === 'surfaces';
  const isLocationDropdownOpen = openDropdown === 'location';
  const isAccessDropdownOpen = openDropdown === 'access';
  const isLightsDropdownOpen = openDropdown === 'lights';

  const toggleDropdown = (dropdown: DropdownId) => {
    setOpenDropdown(current => (current === dropdown ? null : dropdown));
  };

  // Close the open dropdown on an outside click or Escape
  useEffect(() => {
    if (!openDropdown) return;

    const dropdownRefs: Record<DropdownId, React.RefObject<HTMLDivElement>> = {
      sports: sportsDropdownRef,
      surfaces: surfacesDropdownRef,
      location: locationDropdownRef,
      access: accessDropdownRef,
      lights: lightsDropdownRef
    };

    const handleClickOutside = (event: MouseEvent) => {
      const openDropdownElement = dropdownRefs[openDropdown].current;
      if (openDropdownElement && !openDropdownElement.contains(event.target as Node)) {
        setOpenDropdown(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenDropdown(null);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openDropdown]);

  const toggleSport = (sport: string) => {
    setFilters({
      ...filters,
      sport: filters.sport.includes(sport)
        ? filters.sport.filter(s => s !== sport)
        : [...filters.sport, sport]
    });
  };

  const toggleSurface = (surface: string) => {
    setFilters({
      ...filters,
      surface_type: filters.surface_type.includes(surface)
        ? filters.surface_type.filter(s => s !== surface)
        : [...filters.surface_type, surface]
    });
  };

  const toggleSchool = (schoolValue: boolean | undefined) => {
    setFilters({
      ...filters,
      school: filters.school === schoolValue ? undefined : schoolValue
    });
  };

  const toggleAccess = (accessValue: boolean | null | undefined) => {
    setFilters({
      ...filters,
      is_public: filters.is_public === accessValue ? undefined : accessValue
    });
  };

  const toggleLights = (lightsValue: boolean | null | undefined) => {
    setFilters({
      ...filters,
      has_lights: filters.has_lights === lightsValue ? undefined : lightsValue
    });
  };

  const clearAllFilters = () => {
    setFilters({
      sport: [],
      surface_type: [],
      school: undefined,
      is_public: undefined,
      has_lights: undefined
    });
  };

  const hasActiveFilters = filters.sport.length > 0 || filters.surface_type.length > 0 || filters.school !== undefined || filters.is_public !== undefined || filters.has_lights !== undefined;

  return (
    <div className="bg-white border-b border-gray-200 px-6 py-3">
      <div className="flex items-center gap-6">
        {/* Filters Label */}
        <div className="flex items-center gap-2">
          <SlidersIcon className="h-4 w-4 text-gray-600" />
          <span className="text-sm font-medium text-gray-700">Filters:</span>
          <div className="w-px h-4 bg-gray-300"></div>
        </div>

        {/* Sport Filter - Multi-select */}
        <div className="relative" ref={sportsDropdownRef}>
          <button
            onClick={() => toggleDropdown('sports')}
            aria-haspopup="true"
            aria-expanded={isSportsDropdownOpen}
            className="bg-gray-50 border border-gray-300 rounded-lg px-3 py-2 pr-8 text-sm font-medium text-gray-700 hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 cursor-pointer flex items-center gap-2"
          >
            <span>Sports ({filters.sport.length})</span>
            <ChevronDown className={`w-4 h-4 text-gray-500 pointer-events-none transition-transform ${isSportsDropdownOpen ? 'rotate-180' : ''}`} />
          </button>
          {isSportsDropdownOpen && (
            <div className="absolute top-full mt-2 bg-white border border-gray-300 rounded-lg shadow-lg z-50 min-w-[200px] max-h-[300px] overflow-y-auto">
              {availableSports.map((sport) => (
                <label key={sport} className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={filters.sport.includes(sport)}
                    onChange={() => toggleSport(sport)}
                    className="mr-2"
                  />
                  <span className="text-sm">{formatSportLabel(sport)}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {/* Surface Filter - Multi-select */}
        <div className="relative" ref={surfacesDropdownRef}>
          <button
            onClick={() => toggleDropdown('surfaces')}
            aria-haspopup="true"
            aria-expanded={isSurfacesDropdownOpen}
            className="bg-gray-50 border border-gray-300 rounded-lg px-3 py-2 pr-8 text-sm font-medium text-gray-700 hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 cursor-pointer flex items-center gap-2"
          >
            <span>Surfaces ({filters.surface_type.length})</span>
            <ChevronDown className={`w-4 h-4 text-gray-500 pointer-events-none transition-transform ${isSurfacesDropdownOpen ? 'rotate-180' : ''}`} />
          </button>
          {isSurfacesDropdownOpen && (
            <div className="absolute top-full mt-2 bg-white border border-gray-300 rounded-lg shadow-lg z-50 min-w-[200px] max-h-[300px] overflow-y-auto">
              {availableSurfaces.map((surface) => (
                <label key={surface} className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={filters.surface_type.includes(surface)}
                    onChange={() => toggleSurface(surface)}
                    className="mr-2"
                  />
                  <span className="text-sm">{formatSurfaceLabel(surface)}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {/* Location Filter - Radio button style for school/non-school/unknown */}
        <div className="relative" ref={locationDropdownRef}>
          <button
            onClick={() => toggleDropdown('location')}
            aria-haspopup="true"
            aria-expanded={isLocationDropdownOpen}
            className="bg-gray-50 border border-gray-300 rounded-lg px-3 py-2 pr-8 text-sm font-medium text-gray-700 hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 cursor-pointer flex items-center gap-2"
          >
            <span>Location {filters.school === true ? '(Schools)' : filters.school === false ? '(Non-schools)' : ''}</span>
            <ChevronDown className={`w-4 h-4 text-gray-500 pointer-events-none transition-transform ${isLocationDropdownOpen ? 'rotate-180' : ''}`} />
          </button>
          {isLocationDropdownOpen && (
            <div className="absolute top-full mt-2 bg-white border border-gray-300 rounded-lg shadow-lg z-50 min-w-[200px]">
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="location"
                  checked={filters.school === undefined}
                  onChange={() => toggleSchool(undefined)}
                  className="mr-2"
                />
                <span className="text-sm">All Locations</span>
              </label>
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="location"
                  checked={filters.school === true}
                  onChange={() => toggleSchool(true)}
                  className="mr-2"
                />
                <span className="text-sm">Schools Only</span>
              </label>
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="location"
                  checked={filters.school === false}
                  onChange={() => toggleSchool(false)}
                  className="mr-2"
                />
                <span className="text-sm">Non-Schools Only</span>
              </label>
            </div>
          )}
        </div>

        {/* Access Filter - Radio button style for public/private/unknown */}
        <div className="relative" ref={accessDropdownRef}>
          <button
            onClick={() => toggleDropdown('access')}
            aria-haspopup="true"
            aria-expanded={isAccessDropdownOpen}
            className="bg-gray-50 border border-gray-300 rounded-lg px-3 py-2 pr-8 text-sm font-medium text-gray-700 hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 cursor-pointer flex items-center gap-2"
          >
            <span>Access {filters.is_public === true ? '(Public)' : filters.is_public === false ? '(Private)' : filters.is_public === null ? '(Unknown)' : ''}</span>
            <ChevronDown className={`w-4 h-4 text-gray-500 pointer-events-none transition-transform ${isAccessDropdownOpen ? 'rotate-180' : ''}`} />
          </button>
          {isAccessDropdownOpen && (
            <div className="absolute top-full mt-2 bg-white border border-gray-300 rounded-lg shadow-lg z-50 min-w-[200px]">
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="access"
                  checked={filters.is_public === undefined}
                  onChange={() => toggleAccess(undefined)}
                  className="mr-2"
                />
                <span className="text-sm">All Access Types</span>
              </label>
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="access"
                  checked={filters.is_public === true}
                  onChange={() => toggleAccess(true)}
                  className="mr-2"
                />
                <span className="text-sm">Public Only</span>
              </label>
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="access"
                  checked={filters.is_public === false}
                  onChange={() => toggleAccess(false)}
                  className="mr-2"
                />
                <span className="text-sm">Private Only</span>
              </label>
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="access"
                  checked={filters.is_public === null}
                  onChange={() => toggleAccess(null)}
                  className="mr-2"
                />
                <span className="text-sm">Unknown Only</span>
              </label>
            </div>
          )}
        </div>

        {/* Lights Filter - Radio button style for has lights/no lights/unknown */}
        <div className="relative" ref={lightsDropdownRef}>
          <button
            onClick={() => toggleDropdown('lights')}
            aria-haspopup="true"
            aria-expanded={isLightsDropdownOpen}
            className="bg-gray-50 border border-gray-300 rounded-lg px-3 py-2 pr-8 text-sm font-medium text-gray-700 hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 cursor-pointer flex items-center gap-2"
          >
            <span>Lights {filters.has_lights === true ? '(Yes)' : filters.has_lights === false ? '(No)' : filters.has_lights === null ? '(Unknown)' : ''}</span>
            <ChevronDown className={`w-4 h-4 text-gray-500 pointer-events-none transition-transform ${isLightsDropdownOpen ? 'rotate-180' : ''}`} />
          </button>
          {isLightsDropdownOpen && (
            <div className="absolute top-full mt-2 bg-white border border-gray-300 rounded-lg shadow-lg z-50 min-w-[200px]">
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="lights"
                  checked={filters.has_lights === undefined}
                  onChange={() => toggleLights(undefined)}
                  className="mr-2"
                />
                <span className="text-sm">All Courts</span>
              </label>
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="lights"
                  checked={filters.has_lights === true}
                  onChange={() => toggleLights(true)}
                  className="mr-2"
                />
                <span className="text-sm">With Lights</span>
              </label>
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="lights"
                  checked={filters.has_lights === false}
                  onChange={() => toggleLights(false)}
                  className="mr-2"
                />
                <span className="text-sm">No Lights</span>
              </label>
              <label className="flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer">
                <input
                  type="radio"
                  name="lights"
                  checked={filters.has_lights === null}
                  onChange={() => toggleLights(null)}
                  className="mr-2"
                />
                <span className="text-sm">Unknown Only</span>
              </label>
            </div>
          )}
        </div>

        {/* Clear Filters */}
        {hasActiveFilters && (
          <button
            onClick={clearAllFilters}
            className="px-3 py-2 text-sm text-red-500 hover:text-red-700 transition-colors rounded-lg hover:bg-red-50 border border-red-200 hover:border-red-300"
            title="Clear all filters"
          >
            ✕ Clear
          </button>
        )}
      </div>
    </div>
  );
}
