import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StoreContext } from '../state/StoreContext';
import Dashboard from '../pages/Dashboard';
import Reports from '../pages/Reports';
import ReportModal from '../components/ReportModal';
import DigitalTwin from '../pages/DigitalTwin';
import IoTHub from '../pages/IoTHub';
import LiveEventBanner from '../components/LiveEventBanner';
import { buildDynamicMobileCorridor } from '../utils/mobileTwin';
import { snapRoadGraphAtPoint } from '../utils/roadGraph';
import { api } from '../api/client';

vi.mock('../components/HologramRoadTwin', () => ({
  default: ({ corridorKey, mode, mapStyle, cameraPreset }) => (
    <div data-testid="hologram-twin-mock">
      {corridorKey} | {mode} | {mapStyle} | {cameraPreset}
    </div>
  ),
}));

function renderWithStore(ui, customContext = {}) {
  const defaultContext = {
    state: {
      reports: [
        {
          id: 'REP-101',
          location: 'Rashbehari Avenue near Gariahat',
          damage: 'Deep Pothole',
          severity: 'critical',
          status: 'open',
          score: 92,
          created: 1700000000000,
        },
        {
          id: 'REP-102',
          location: 'Salt Lake Sector V',
          damage: 'Alligator Crack',
          severity: 'moderate',
          status: 'assigned',
          score: 74,
          created: 1699990000000,
        },
      ],
      fleet: [
        { id: 'FL-01', name: 'Inspection Van 1', status: 'En Route' },
        { id: 'FL-02', name: 'Repair Truck A', status: 'Maintenance' },
      ],
      activity: [
        { id: 'ACT-01', text: 'Report REP-101 registered', icon: '✦', tone: 'blue', time: '10m ago' },
      ],
      workflow: [],
      notifications: [],
      connected: true,
      modalOpen: false,
      reportSearchTerm: '',
      reportSeverityFilter: 'all',
      ...(customContext.state || {}),
    },
    stats: {
      critical: 1,
      moderate: 1,
      total: 2,
      resolved: 0,
      openWorkOrders: 2,
      ...(customContext.stats || {}),
    },
    unreadCount: 0,
    navigate: vi.fn(),
    openModal: vi.fn(),
    closeModal: vi.fn(),
    setReportSearch: vi.fn(),
    setReportFilter: vi.fn(),
    advanceReportStatus: vi.fn(),
    submitReport: vi.fn(),
    showToast: vi.fn(),
    ...customContext,
  };

  return {
    ...render(
      <StoreContext.Provider value={defaultContext}>
        {ui}
      </StoreContext.Provider>
    ),
    context: defaultContext,
  };
}

describe('Frontend Smoke Tests (Vitest + RTL)', () => {
  describe('Dashboard.jsx Smoke Test', () => {
    it('renders hero banner, headlines, and primary action buttons without crashing', () => {
      const { context } = renderWithStore(<Dashboard />);
      expect(screen.getByText(/Safer Roads/i)).toBeInTheDocument();
      expect(screen.getByText(/Stronger Communities/i)).toBeInTheDocument();
      expect(screen.getByText(/AI-powered detection/i)).toBeInTheDocument();

      const reportBtn = screen.getByRole('button', { name: /Report Road Damage/i });
      expect(reportBtn).toBeInTheDocument();
      fireEvent.click(reportBtn);
      expect(context.openModal).toHaveBeenCalled();
    });

    it('renders KPI metrics and system online status', () => {
      renderWithStore(<Dashboard />);
      expect(screen.getByText(/System Online/i)).toBeInTheDocument();
      expect(screen.getByText(/Critical Issues/i)).toBeInTheDocument();
      expect(screen.getByText(/Moderate Issues/i)).toBeInTheDocument();
      expect(screen.getAllByText(/Total Detections/i)[0]).toBeInTheDocument();
    });

    it('handles disconnected/offline state without throwing', () => {
      renderWithStore(<Dashboard />, {
        state: {
          reports: [],
          fleet: [],
          activity: [],
          connected: false,
          modalOpen: false,
        },
        stats: { critical: 0, moderate: 0, total: 0, resolved: 0, openWorkOrders: 0 },
      });
      expect(screen.getByText(/Reconnecting…/i)).toBeInTheDocument();
    });
  });

  describe('Reports.jsx Smoke Test', () => {
    it('renders report management table and header information', () => {
      renderWithStore(<Reports />);
      expect(screen.getByText(/Road Damage Reports/i)).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/Search location or damage/i)).toBeInTheDocument();
      expect(screen.getByText(/Rashbehari Avenue/i)).toBeInTheDocument();
      expect(screen.getByText(/Salt Lake Sector V/i)).toBeInTheDocument();
    });

    it('triggers filter updates when user types in search box', () => {
      const { context } = renderWithStore(<Reports />);
      const searchInput = screen.getByPlaceholderText(/Search location or damage/i);
      fireEvent.change(searchInput, { target: { value: 'Gariahat' } });
      expect(context.setReportSearch).toHaveBeenCalledWith('Gariahat');
    });

    it('renders cleanly with zero reports', () => {
      renderWithStore(<Reports />, {
        state: {
          reports: [],
          fleet: [],
          activity: [],
          reportSearchTerm: '',
          reportSeverityFilter: 'all',
        },
      });
      expect(screen.getByText(/Road Damage Reports/i)).toBeInTheDocument();
      expect(screen.getByText(/No reports match your search/i)).toBeInTheDocument();
    });
  });

  describe('ReportModal.jsx Smoke Test', () => {
    it('does not render modal dialog when modalOpen is false', () => {
      const { container } = renderWithStore(<ReportModal />, {
        state: { modalOpen: false },
      });
      expect(container.firstChild).toBeNull();
    });

    it('renders modal with damage type choices and inputs when modalOpen is true', () => {
      renderWithStore(<ReportModal />, {
        state: { modalOpen: true },
      });
      expect(screen.getByText(/Report Road Damage/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/Damage Type/i)).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/e\.g\. Station Road/i)).toBeInTheDocument();
    });

    it('shows validation error when attempting to submit with empty location', () => {
      renderWithStore(<ReportModal />, {
        state: { modalOpen: true },
      });
      const submitBtn = screen.getByRole('button', { name: /Submit Report/i });
      fireEvent.click(submitBtn);
      expect(screen.getByText(/Location is required/i)).toBeInTheDocument();
    });

    it('calls submitReport with entered location on valid submission', async () => {
      const submitMock = vi.fn().mockResolvedValue({ report: { id: 'REP-999' } });
      renderWithStore(<ReportModal />, {
        state: { modalOpen: true },
        submitReport: submitMock,
      });

      const locationInput = screen.getByPlaceholderText(/e\.g\. Station Road/i);
      fireEvent.change(locationInput, { target: { value: 'Park Street Crossroad' } });

      const submitBtn = screen.getByRole('button', { name: /Submit Report/i });
      fireEvent.click(submitBtn);

      await waitFor(() => {
        expect(submitMock).toHaveBeenCalledWith(
          expect.objectContaining({
            location: 'Park Street Crossroad',
          })
        );
      });
    });
  });

  describe('DigitalTwin.jsx Smoke Test', () => {
    it('renders 3D Google Maps Digital Twin controls, modes, and telemetry', () => {
      const { context } = renderWithStore(<DigitalTwin />);
      expect(screen.getByText(/Vehicle-to-Infrastructure \(V2I\) Digital Twin/i)).toBeInTheDocument();
      expect(screen.getByTestId('hologram-twin-mock')).toHaveTextContent('em_bypass | v2i_aware | hologram | isometric');
      expect(screen.getByText('87.6s')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Baseline \(No V2I\)/i }));
      expect(screen.getByText('205.2s')).toBeInTheDocument();
      expect(context.showToast).toHaveBeenCalled();

      fireEvent.change(screen.getByLabelText(/Select Corridor/i), { target: { value: 'howrah_bridge' } });
      fireEvent.click(screen.getByRole('button', { name: /Satellite \(Esri\)/i }));
      fireEvent.click(screen.getByRole('button', { name: /Top-Down/i }));
      expect(screen.getByTestId('hologram-twin-mock')).toHaveTextContent('howrah_bridge | baseline | hybrid | top');
    });
  });

  describe('Optimistic Locking & Dedupe Display in Reports.jsx', () => {
    it('shows version, confidence count badge, and triggers atomic Claim action', () => {
      const claimMock = vi.fn();
      renderWithStore(<Reports />, {
        claimReportTicket: claimMock,
        state: {
          reports: [
            {
              id: 'REP-500',
              location: 'Salt Lake Sector V',
              damage: 'Deep Pothole',
              severity: 'critical',
              status: 'open',
              score: 95,
              version: 3,
              confidenceCount: 15,
              created: 1700000000000,
            },
          ],
          fleet: [],
          activity: [],
          reportSearchTerm: '',
          reportSeverityFilter: 'all',
        },
      });
      expect(screen.getByText(/v3 · ×15/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /^Claim$/i }));
      expect(claimMock).toHaveBeenCalledWith('REP-500', 'F-01');
    });
  });

  describe('IoTHub.jsx Smoke Test', () => {
    it('loads named IoT devices, triggers simulated shockwave, and renders mobile capture URL input', async () => {
      const devicesSpy = vi.spyOn(api, 'getIoTDevices').mockResolvedValue({
        devices: [
          {
            id: 'OBU-ESP32-KOL-01',
            name: 'Municipal Fleet Van #4 (ESP32-S3 + MPU6050 + NEO-M8N)',
            type: 'OBU',
            status: 'online',
            firmware: 'v2.4.1-edge',
            batteryPct: 98,
            location: { locality: 'Ballygunge', city: 'Kolkata' },
          },
          {
            id: 'MOB-WEB-4F2A',
            name: 'Citizen Phone Ingestion (Web Sensor API)',
            type: 'MOBILE',
            status: 'standby',
            firmware: 'PWA-v1.4',
            batteryPct: 84,
            location: { locality: 'Shibpur', city: 'Howrah' },
          },
        ],
      });
      const bumpSpy = vi.spyOn(api, 'simulateIoTBump').mockResolvedValue({
        ok: true,
        message: 'Hardware shockwave (> 2.85g) registered by OBU-ESP32-KOL-01',
        report: { id: 'RG-9999' },
        merged: false,
      });

      const mobileInfoSpy = vi.spyOn(api, 'getIoTMobileInfo').mockResolvedValue({
        publicMobileUrl: 'https://tunnel.example.com/mobile.html',
        lanMobileUrl: 'http://192.168.1.5:5001/mobile.html',
        isPublicConfigured: true,
      });
      const canvasSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
      try {
        localStorage.clear();
        renderWithStore(<IoTHub />);
        expect(await screen.findByText(/Municipal Fleet Van #4/i)).toBeInTheDocument();
        expect(screen.getByText(/Citizen Phone Ingestion/i)).toBeInTheDocument();
        const urlInput = screen.getByLabelText(/Mobile capture URL/i);
        await waitFor(() => {
          expect(urlInput).toHaveValue('https://tunnel.example.com/mobile.html');
        });
        expect(localStorage.getItem('roadguard_mobile_capture_url')).toBe('https://tunnel.example.com/mobile.html');

        // Switching to localhost/127.0.0.1 blocks rendering a broken QR code
        fireEvent.change(urlInput, { target: { value: 'http://127.0.0.1:5001/mobile.html' } });
        expect(await screen.findByText(/NOT SCANNABLE/i)).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /Simulate ESP32 Pothole Strike \(2\.85g\)/i }));
        await waitFor(() => {
          expect(bumpSpy).toHaveBeenCalledWith({
            deviceId: 'OBU-ESP32-KOL-01',
            peakG: 2.85,
            defectType: 'Deep Pothole',
          });
        });
        expect(await screen.findByText(/\[SIMULATED\].*RG-9999/i)).toBeInTheDocument();
      } finally {
        localStorage.clear();
        canvasSpy.mockRestore();
        mobileInfoSpy.mockRestore();
        devicesSpy.mockRestore();
        bumpSpy.mockRestore();
      }
    });
  });

  describe('Temporary Live Phone 3D Twin & Cross-App Banner', () => {
    it('builds a dynamic temporary corridor from valid phone GPS and rejects invalid coords', () => {
      expect(buildDynamicMobileCorridor({ location: { lat: 999, lng: 88.3 } })).toBeNull();

      const realGps = buildDynamicMobileCorridor({
        deviceId: 'MOB-WEB-REAL',
        peakG: 3.1,
        demoCoordinates: false,
        location: { lat: 22.5535, lng: 88.3534 },
        report: { id: 'RG-777', locality: 'Park Street', severity: 'critical', score: 94 },
        timestamp: 1700000123000,
      });
      expect(realGps.id).toBe('live_mobile_twin');
      expect(realGps.isTemporary).toBe(true);
      expect(realGps.demoCoordinates).toBe(false);
      expect(realGps.code).toBe('LIVE PHONE · REAL GPS');
      expect(realGps.mainRoad).toHaveLength(5);
      expect(realGps.detourRoad).toHaveLength(4);
      expect(realGps.hazard.lat).toBe(22.5535);
    });

    it('renders LiveEventBanner with priority pill and quick-jump actions to Map and 3D Twin', () => {
      const openMapMock = vi.fn();
      const openTwinMock = vi.fn();
      const dismissMock = vi.fn();
      renderWithStore(<LiveEventBanner />, {
        openLiveMapReport: openMapMock,
        openLiveTwin: openTwinMock,
        dismissLiveBanner: dismissMock,
        state: {
          reports: [],
          fleet: [],
          activity: [],
          liveEventBanner: {
            id: 'RG-888-1',
            deviceId: 'MOB-WEB-9A',
            peakG: 2.9,
            priority: 'critical',
            score: 92,
            reportId: 'RG-888',
            locality: 'Ballygunge',
            demoCoordinates: true,
          },
        },
      });
      expect(screen.getByText('CRITICAL')).toBeInTheDocument();
      expect(screen.getByText('DEMO COORDS')).toBeInTheDocument();
      expect(screen.getByText(/MOB-WEB-9A/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /View on Live Map/i }));
      expect(openMapMock).toHaveBeenCalledWith('RG-888');
      fireEvent.click(screen.getByRole('button', { name: /Open Live 3D Twin/i }));
      expect(openTwinMock).toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /Dismiss live phone alert/i }));
      expect(dismissMock).toHaveBeenCalled();
    });

    it('displays temporary Live Phone Twin banner and resets cleanly in DigitalTwin.jsx', () => {
      const setCorridorMock = vi.fn();
      const setAutoFollowMock = vi.fn();
      const liveTwin = buildDynamicMobileCorridor({
        deviceId: 'MOB-WEB-42',
        peakG: 2.85,
        demoCoordinates: true,
        location: { lat: 22.5265, lng: 88.3654 },
        report: { id: 'RG-901', locality: 'Ballygunge', severity: 'critical', score: 90 },
        timestamp: 1700000200000,
      });

      renderWithStore(<DigitalTwin />, {
        setSelectedCorridorKey: setCorridorMock,
        setAutoFollowMobile: setAutoFollowMock,
        state: {
          reports: [],
          fleet: [],
          activity: [],
          obuEvents: [],
          liveMobileTwin: liveTwin,
          selectedCorridorKey: 'live_mobile_twin',
          autoFollowMobile: false,
        },
      });

      expect(screen.getByText(/TEMPORARY TWIN/i)).toBeInTheDocument();
      expect(screen.getByText('DEMO COORDS')).toBeInTheDocument();
      expect(screen.getByText(/MOB-WEB-42/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Reset to Kolkata Corridors/i }));
      expect(setCorridorMock).toHaveBeenCalledWith('em_bypass');

      fireEvent.click(screen.getByLabelText(/Auto-follow phone/i));
      expect(setAutoFollowMock).toHaveBeenCalledWith(true);
    });

    it('snaps Live Phone Twin onto real OSM roads and routes detour around hazard via Dijkstra', () => {
      // Synthetic 2-parallel-street city block with cross connectors (exact shared OSM intersection coords)
      const p = (lat, lng) => ({ lat, lng });
      const rawRoads = [
        {
          id: 1,
          highway: 'primary',
          name: 'Park Street',
          points: [
            p(22.5530, 88.3500),
            p(22.5530, 88.3520),
            p(22.5530, 88.3540),
            p(22.5530, 88.3560),
          ],
        },
        {
          id: 2,
          highway: 'secondary',
          name: 'Camac Parallel',
          points: [
            p(22.5542, 88.3500),
            p(22.5542, 88.3520),
            p(22.5542, 88.3540),
            p(22.5542, 88.3560),
          ],
        },
        {
          id: 3,
          highway: 'residential',
          name: 'West Connector',
          points: [p(22.5530, 88.3500), p(22.5542, 88.3500)],
        },
        {
          id: 4,
          highway: 'residential',
          name: 'East Connector',
          points: [p(22.5530, 88.3560), p(22.5542, 88.3560)],
        },
      ];

      const snapped = snapRoadGraphAtPoint({ lat: 22.55304, lng: 88.3531 }, rawRoads);
      expect(snapped).not.toBeNull();
      expect(snapped.roadName).toBe('Park Street');
      expect(snapped.snappedDistMeters).toBeLessThan(10);
      expect(snapped.mainRoad.every((pt) => pt.lat === 22.5530)).toBe(true);
      expect(snapped.detourSource).toBe('osm-graph-dijkstra');
      expect(snapped.detourRoad.some((pt) => pt.lat === 22.5542)).toBe(true);
    });

    it('returns null gracefully when Overpass contains no drivable roads', () => {
      expect(snapRoadGraphAtPoint({ lat: 22.553, lng: 88.353 }, [
        { id: 10, highway: 'footway', points: [{ lat: 22.553, lng: 88.353 }, { lat: 22.554, lng: 88.354 }] },
      ])).toBeNull();
    });
  });
});
