import '@testing-library/jest-dom';
import { vi } from 'vitest';

// Global mocks for jsdom environment

// Leaflet mock
global.L = {
  map: () => ({
    setView: vi.fn().mockReturnThis(),
    remove: vi.fn(),
    addLayer: vi.fn().mockReturnThis(),
    removeLayer: vi.fn().mockReturnThis(),
    fitBounds: vi.fn(),
  }),
  tileLayer: () => ({
    addTo: vi.fn().mockReturnThis(),
  }),
  layerGroup: () => ({
    addTo: vi.fn().mockReturnThis(),
    clearLayers: vi.fn(),
    addLayer: vi.fn(),
  }),
  circleMarker: () => ({
    bindPopup: vi.fn().mockReturnThis(),
    addTo: vi.fn().mockReturnThis(),
  }),
  marker: () => ({
    bindPopup: vi.fn().mockReturnThis(),
    addTo: vi.fn().mockReturnThis(),
  }),
  divIcon: vi.fn(),
};

// URL.createObjectURL and revokeObjectURL mock
if (typeof window !== 'undefined') {
  window.URL.createObjectURL = vi.fn(() => 'blob:mock-url');
  window.URL.revokeObjectURL = vi.fn();
}
