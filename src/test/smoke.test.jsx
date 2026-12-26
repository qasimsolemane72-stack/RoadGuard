import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StoreContext } from '../state/StoreContext';
import Dashboard from '../pages/Dashboard';
import Reports from '../pages/Reports';
import ReportModal from '../components/ReportModal';
import DigitalTwin from '../pages/DigitalTwin';
import IoTHub from '../pages/IoTHub';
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

      const canvasSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
      try {
        renderWithStore(<IoTHub />);
        expect(await screen.findByText(/Municipal Fleet Van #4/i)).toBeInTheDocument();
        expect(screen.getByText(/Citizen Phone Ingestion/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Mobile capture URL/i)).toBeInTheDocument();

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
        canvasSpy.mockRestore();
        devicesSpy.mockRestore();
        bumpSpy.mockRestore();
      }
    });
  });
});
