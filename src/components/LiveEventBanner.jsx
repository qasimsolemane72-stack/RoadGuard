import { useStore } from '../state/StoreContext';

const PRIORITY_STYLE = {
  critical: { bg: 'rgba(255, 59, 92, 0.2)', border: '#ff3b5c', color: '#ff8ea1', label: 'CRITICAL' },
  moderate: { bg: 'rgba(245, 158, 11, 0.2)', border: '#f59e0b', color: '#fcd34d', label: 'MODERATE' },
  minor: { bg: 'rgba(16, 185, 129, 0.2)', border: '#10b981', color: '#6ee7b7', label: 'MINOR' },
};

export default function LiveEventBanner() {
  const { state, dismissLiveBanner, openLiveTwin, openLiveMapReport } = useStore();
  const banner = state.liveEventBanner;
  if (!banner) return null;

  const badge = PRIORITY_STYLE[banner.priority] || PRIORITY_STYLE.critical;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        right: 20,
        bottom: 68,
        zIndex: 1200,
        width: 'min(390px, calc(100vw - 32px))',
        background: 'rgba(4, 17, 34, 0.96)',
        border: `1px solid ${badge.border}`,
        borderRadius: 12,
        padding: '12px 14px',
        boxShadow: '0 12px 36px rgba(0, 0, 0, 0.55)',
        backdropFilter: 'blur(10px)',
        color: '#eaf4ff',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: 10,
              fontWeight: 800,
              letterSpacing: 0.8,
              padding: '2px 7px',
              borderRadius: 999,
              background: badge.bg,
              color: badge.color,
              border: `1px solid ${badge.border}`,
            }}
          >
            {badge.label}
          </span>
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              padding: '2px 7px',
              borderRadius: 999,
              background: banner.demoCoordinates ? 'rgba(251, 191, 36, 0.16)' : 'rgba(0, 240, 255, 0.16)',
              color: banner.demoCoordinates ? '#fcd34d' : '#7dd3fc',
              border: `1px solid ${banner.demoCoordinates ? 'rgba(251, 191, 36, 0.45)' : 'rgba(0, 240, 255, 0.45)'}`,
            }}
          >
            {banner.demoCoordinates ? 'DEMO COORDS' : 'REAL GPS'}
          </span>
        </div>
        <button
          type="button"
          aria-label="Dismiss live phone alert"
          onClick={dismissLiveBanner}
          style={{
            background: 'transparent',
            border: 0,
            color: '#7fa3c9',
            fontSize: 14,
            cursor: 'pointer',
            padding: '0 4px',
          }}
        >
          ✕
        </button>
      </div>

      <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 2 }}>
        Phone input: {banner.peakG.toFixed(2)}g from {banner.deviceId}
      </div>
      <div style={{ fontSize: 11.5, color: '#9fc0e0', marginBottom: 10 }}>
        Report <strong>{banner.reportId || 'NEW'}</strong> · {banner.locality}
        {banner.score !== null && banner.score !== undefined ? ` · Score ${banner.score}/100` : ''}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => openLiveMapReport(banner.reportId)}
          style={{
            flex: 1,
            background: 'rgba(56, 189, 248, 0.18)',
            color: '#bae6fd',
            border: '1px solid #38bdf8',
            borderRadius: 7,
            padding: '7px 10px',
            fontSize: 11.5,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          View on Live Map
        </button>
        <button
          type="button"
          onClick={openLiveTwin}
          style={{
            flex: 1,
            background: 'linear-gradient(135deg, #00f0ff, #2563eb)',
            color: '#030b18',
            border: 0,
            borderRadius: 7,
            padding: '7px 10px',
            fontSize: 11.5,
            fontWeight: 800,
            cursor: 'pointer',
          }}
        >
          Open Live 3D Twin
        </button>
      </div>
    </div>
  );
}
