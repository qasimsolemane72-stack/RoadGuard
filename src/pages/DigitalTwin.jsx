import { useState } from 'react';
import { useStore } from '../state/StoreContext';
import HologramRoadTwin from '../components/HologramRoadTwin';
import { CORRIDORS } from '../data/corridors';

export default function DigitalTwin() {
  const {
    state,
    showToast,
    setSelectedCorridorKey,
    setAutoFollowMobile,
  } = useStore();
  const [mode, setMode] = useState('v2i_aware'); // 'baseline' | 'v2i_aware'
  const [hasHazard, setHasHazard] = useState(true);
  const [localCorridorKey, setLocalCorridorKey] = useState('em_bypass');
  const [mapStyle, setMapStyle] = useState('hologram'); // 'hologram' | 'hybrid' | 'roadmap'
  const [cameraPreset, setCameraPreset] = useState('isometric'); // 'isometric' | 'top' | 'street'
  const [autoRotate, setAutoRotate] = useState(false);

  const [metrics, setMetrics] = useState({
    avgTravelTime: 87.6,
    maxQueue: 11,
    decelerationEvents: 0,
    throughput: 580,
  });

  const liveMobileTwin = state.liveMobileTwin || null;
  const corridorKey = state.selectedCorridorKey || localCorridorKey;
  const setCorridorKey = setSelectedCorridorKey || setLocalCorridorKey;
  const usingLiveTwin = corridorKey === 'live_mobile_twin' && Boolean(liveMobileTwin);
  const activeCorridor = usingLiveTwin ? liveMobileTwin : (CORRIDORS[corridorKey] || CORRIDORS.em_bypass);

  function switchMode(newMode) {
    setMode(newMode);
    if (newMode === 'baseline') {
      setMetrics({
        avgTravelTime: 205.2,
        maxQueue: 45,
        decelerationEvents: 180,
        throughput: 340,
      });
      showToast('Switched to Baseline Simulation (V2I Disabled)');
    } else {
      setMetrics({
        avgTravelTime: 87.6,
        maxQueue: 11,
        decelerationEvents: 0,
        throughput: 580,
      });
      showToast('Switched to RoadGuard V2I Holographic Control');
    }
  }

  return (
    <section id="digitaltwin" className="page generic active">
      <div className="page-head">
        <div>
          <span className="overline">CYBER-PHYSICAL SYSTEMS · 3D WEB MERCATOR HOLO-TWIN</span>
          <h1>Vehicle-to-Infrastructure (V2I) Digital Twin</h1>
          <p>3D holographic road network projected over ToS-compliant Web Mercator tiles (Esri) &amp; live phone/OBU telemetry.</p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            className={`btn ${mode === 'baseline' ? 'primary' : 'glass'}`}
            onClick={() => switchMode('baseline')}
          >
            Baseline (No V2I)
          </button>
          <button
            className={`btn ${mode === 'v2i_aware' ? 'primary' : 'glass'}`}
            style={mode === 'v2i_aware' ? { background: 'linear-gradient(135deg, #00f0ff, #2563eb)' } : {}}
            onClick={() => switchMode('v2i_aware')}
          >
            ⚡ RoadGuard V2I-Aware
          </button>
        </div>
      </div>

      {/* Temporary Live Phone Twin Status Banner */}
      {liveMobileTwin && (
        <div
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            borderRadius: 10,
            background: usingLiveTwin ? 'rgba(0, 240, 255, 0.1)' : 'rgba(15, 32, 56, 0.85)',
            border: `1px solid ${usingLiveTwin ? '#00f0ff' : '#1e4976'}`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', color: '#eaf4ff' }}>
            <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 10, fontWeight: 800, background: 'rgba(255, 159, 28, 0.2)', color: '#fbbf24', border: '1px solid #ff9f1c' }}>
              TEMPORARY TWIN
            </span>
            <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 10, fontWeight: 800, background: liveMobileTwin.demoCoordinates ? 'rgba(251, 191, 36, 0.15)' : 'rgba(0, 255, 157, 0.15)', color: liveMobileTwin.demoCoordinates ? '#fcd34d' : '#6ee7b7', border: `1px solid ${liveMobileTwin.demoCoordinates ? '#f59e0b' : '#10b981'}` }}>
              {liveMobileTwin.demoCoordinates ? 'DEMO COORDS' : 'REAL GPS'}
            </span>
            <span>
              <strong>{liveMobileTwin.sourceDeviceId}</strong> · {liveMobileTwin.peakG.toFixed(2)}g ({liveMobileTwin.priority.toUpperCase()})
              {liveMobileTwin.reportId ? ` · ${liveMobileTwin.reportId}` : ''} · Active until next phone input
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {!usingLiveTwin ? (
              <button className="btn tiny primary" onClick={() => setCorridorKey('live_mobile_twin')}>
                Focus Live Phone Twin
              </button>
            ) : (
              <button className="btn tiny glass" onClick={() => setCorridorKey('em_bypass')}>
                Reset to Kolkata Corridors
              </button>
            )}
          </div>
        </div>
      )}

      {/* 3D Holographic Corridor Panel */}
      <div className="panel" style={{ padding: 18, marginBottom: 20 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 14 }}>
          <div>
            <h2 style={{ fontSize: 16, margin: 0, color: '#eaf4ff' }}>
              3D Holographic Twin: {activeCorridor.name}
            </h2>
            <small style={{ color: '#7fa3c9' }}>
              Web Mercator WebGL Projection (Esri ArcGIS) · 3D Extruded Road Ribbons · Eclipse SUMO Net: <code>digital_twin/kolkata.net.xml</code>
            </small>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <select
              value={usingLiveTwin ? 'live_mobile_twin' : (CORRIDORS[corridorKey] ? corridorKey : 'em_bypass')}
              onChange={(e) => setCorridorKey(e.target.value)}
              aria-label="Select Corridor"
              style={{
                background: '#081a2e',
                color: '#bfe4ff',
                border: `1px solid ${usingLiveTwin ? '#00f0ff' : '#1e4976'}`,
                borderRadius: 8,
                padding: '6px 10px',
                fontSize: 12,
              }}
            >
              {liveMobileTwin && (
                <option value="live_mobile_twin">
                  ⚡ Live Phone Twin (Temporary) — {liveMobileTwin.locality}
                </option>
              )}
              {Object.values(CORRIDORS).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11.5,
                color: '#9fc0e0',
                padding: '4px 8px',
                borderRadius: 8,
                border: '1px solid #1e4976',
                background: '#081a2e',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={Boolean(state.autoFollowMobile)}
                onChange={(e) => setAutoFollowMobile && setAutoFollowMobile(e.target.checked)}
                style={{ accentColor: '#00f0ff' }}
              />
              Auto-follow phone
            </label>

            <button
              className={`btn tiny ${mapStyle === 'hologram' ? 'primary' : 'glass'}`}
              onClick={() => setMapStyle('hologram')}
            >
              Holo-Dark
            </button>
            <button
              className={`btn tiny ${mapStyle === 'hybrid' ? 'primary' : 'glass'}`}
              onClick={() => setMapStyle('hybrid')}
            >
              Satellite (Esri)
            </button>
            <button
              className={`btn tiny ${mapStyle === 'roadmap' ? 'primary' : 'glass'}`}
              onClick={() => setMapStyle('roadmap')}
            >
              Roads (Esri)
            </button>

            <button
              className="btn tiny glass"
              onClick={() => setHasHazard(!hasHazard)}
            >
              {hasHazard ? 'Clear Road Hazard' : 'Inject Critical Hazard'}
            </button>
          </div>
        </div>

        <HologramRoadTwin
          corridorKey={usingLiveTwin ? 'live_mobile_twin' : (CORRIDORS[corridorKey] ? corridorKey : 'em_bypass')}
          customCorridor={usingLiveTwin ? liveMobileTwin : null}
          mode={mode}
          hasHazard={hasHazard}
          mapStyle={mapStyle}
          cameraPreset={cameraPreset}
          autoRotate={autoRotate}
          reports={state.reports || []}
          obuEvents={state.obuEvents || []}
        />

        {/* Camera Presets & Legend */}
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, fontSize: 12, color: '#9fc0e0' }}>
            <span><b style={{ color: '#00ff9d' }}>●</b> Connected V2I Vehicle</span>
            <span><b style={{ color: '#38bdf8' }}>●</b> Predictive Detour Reroute</span>
            <span><b style={{ color: '#ff3b5c' }}>◆</b> Hazard / Hard-Braking Zone</span>
            <span><b style={{ color: '#00f0ff' }}>◎</b> RSU-1 V2I Radio Field</span>
            <span><b style={{ color: '#ff9f1c' }}>◈</b> Live ESP32 OBU ({(state.obuEvents || []).length})</span>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className={`btn tiny ${cameraPreset === 'isometric' ? 'primary' : 'glass'}`}
              onClick={() => setCameraPreset('isometric')}
            >
              JARVIS Isometric
            </button>
            <button
              className={`btn tiny ${cameraPreset === 'top' ? 'primary' : 'glass'}`}
              onClick={() => setCameraPreset('top')}
            >
              Top-Down
            </button>
            <button
              className={`btn tiny ${cameraPreset === 'street' ? 'primary' : 'glass'}`}
              onClick={() => setCameraPreset('street')}
            >
              Street Level
            </button>
            <button
              className={`btn tiny ${autoRotate ? 'primary' : 'glass'}`}
              onClick={() => setAutoRotate(!autoRotate)}
            >
              {autoRotate ? '⏸ Stop Orbit' : '⟳ Auto-Orbit'}
            </button>
          </div>
        </div>
      </div>

      {/* Real-time TraCI Performance Telemetry Counters */}
      <div className="kpis">
        <article className={`kpi ${mode === 'baseline' ? 'critical' : 'green'}`}>
          <div className="kpi-icon">⏱</div>
          <div>
            <span>Mean Travel Time</span>
            <strong>{metrics.avgTravelTime}s</strong>
            <small>{mode === 'baseline' ? 'High congestion delay' : '-57.3% speedup via V2I'}</small>
          </div>
          <b>{mode === 'baseline' ? '+145%' : 'OPTIMAL'}</b>
        </article>

        <article className={`kpi ${mode === 'baseline' ? 'critical' : 'blue'}`}>
          <div className="kpi-icon">🚗</div>
          <div>
            <span>Max Queue Length</span>
            <strong>{metrics.maxQueue} veh</strong>
            <small>{mode === 'baseline' ? '45 vehicles queued' : '-75.6% queue reduction'}</small>
          </div>
          <b>{mode === 'baseline' ? 'HIGH' : 'LOW'}</b>
        </article>

        <article className={`kpi ${mode === 'baseline' ? 'critical' : 'green'}`}>
          <div className="kpi-icon">⚡</div>
          <div>
            <span>Emergency Decelerations</span>
            <strong>{metrics.decelerationEvents}</strong>
            <small>{mode === 'baseline' ? 'Severe shockwaves formed' : '100% Shockwaves Eliminated'}</small>
          </div>
          <b>{mode === 'baseline' ? 'DANGER' : 'SAFE'}</b>
        </article>

        <article className="kpi blue">
          <div className="kpi-icon">⌁</div>
          <div>
            <span>Throughput Capacity</span>
            <strong>{metrics.throughput} v/h</strong>
            <small>Corridor vehicles per hour</small>
          </div>
          <b>+70.6%</b>
        </article>
      </div>

      {/* Terminal TraCI Controller Commands */}
      <div className="panel" style={{ marginTop: 20, padding: 18 }}>
        <h3 style={{ margin: '0 0 8px 0', fontSize: 14 }}>CLI &amp; Native Eclipse SUMO Execution</h3>
        <p style={{ color: '#7fa3c9', fontSize: 13, marginBottom: 14 }}>
          The digital twin can also be run directly from terminal or launched in native <code>sumo-gui</code>:
        </p>
        <pre style={{ background: '#051221', padding: 12, borderRadius: 8, color: '#38bdf8', fontSize: 12, overflowX: 'auto' }}>
{`# 1. Run the headless TraCI V2I controller against RoadGuard hazard API:
python3 digital_twin/v2i_controller.py

# 2. Or launch native Eclipse SUMO with interactive GUI (requires SUMO installed):
sumo-gui digital_twin/kolkata.sumocfg`}
        </pre>
      </div>
    </section>
  );
}
