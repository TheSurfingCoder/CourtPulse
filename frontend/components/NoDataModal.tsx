'use client';

import { useEffect } from 'react';
import { X } from 'lucide-react';

interface NoDataModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Widens the search. Omit when the map can't zoom out any further and still search. */
  onZoomOut?: () => void;
}

export default function NoDataModal({ isOpen, onClose, onZoomOut }: NoDataModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="no-data-modal-title"
    >
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-white rounded-lg shadow-xl max-w-md w-full mx-4 p-6">
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 text-gray-400 hover:text-gray-600"
        >
          <X className="h-5 w-5" />
        </button>
        <div className="text-center">
          <div className="text-6xl mb-4">😔</div>
          <h2 id="no-data-modal-title" className="text-2xl font-bold text-gray-900 mb-2">
            Sorry, no courts found in this area
          </h2>
          <p className="text-gray-600 mb-6">
            {onZoomOut
              ? 'Try zooming out to search a wider area, or move the map and search somewhere else.'
              : 'Try moving the map and searching somewhere else.'}
          </p>
          <div className="flex justify-center gap-3">
            {onZoomOut && (
              <button
                onClick={onZoomOut}
                className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg transition-colors"
              >
                Zoom out &amp; search
              </button>
            )}
            <button
              onClick={onClose}
              className={
                onZoomOut
                  ? 'px-6 py-2 border border-gray-200 text-gray-600 hover:bg-gray-50 font-medium rounded-lg transition-colors'
                  : 'px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg transition-colors'
              }
            >
              Got it
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
