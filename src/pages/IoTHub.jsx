import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '../api/client';
import { socket } from '../api/socket';

const MOBILE_URL_STORAGE_KEY = 'roadguard_mobile_capture_url';

function isLocalHostname(hostname) {
  return ['localhost', '127.0.0.1', '0.0.0.0', '::1'].includes(hostname);
}

function defaultMobileUrl() {
  if (typeof localStorage !== 'undefined') {
    const saved = (localStorage.getItem(MOBILE_URL_STORAGE_KEY) || '').trim();
    if (saved) return saved;
  }
  const backendOrigin = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/$/, '');
  if (backendOrigin) return `${backendOrigin}/mobile.html`;
  if (typeof window !== 'undefined') return `${window.location.origin}/mobile.html`;
  return '/mobile.html';
}

function isUrlUnreachableFromPhone(url) {
  try {
    const parsed = new URL(url);
    return isLocalHostname(parsed.hostname);
  } catch {
    return true;
  }
}

function sourceLabel(source) {
  if (source === 'mobile') return 'REAL PHONE';
  if (source === 'obu') return 'OBU SENSOR';
  if (source === 'simulator') return 'SIMULATED';
  return 'EDGE IOT';
}

function mobileUrlWarning(url) {
  try {
    const parsed = new URL(url);
    if (isLocalHostname(parsed.hostname)) {
      return `Phones cannot reach "${parsed.hostname}" — QR disabled until you enter an HTTPS tunnel URL (e.g. cloudflared / ngrok) or Railway URL.`;
    }
    if (parsed.protocol === 'http:') {
      return 'HTTP on a phone blocks accelerometer & GPS. Use an HTTPS tunnel (cloudflared / ngrok) or Railway HTTPS URL.';
    }
    return '';
  } catch {
    return 'Enter a valid full URL ending in /mobile.html.';
  }
}

export default function IoTHub() {
  const [devices, setDevices] = useState([]);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [selectedDevice, setSelectedDevice] = useState(null);
  const [activeTab, setActiveTab] = useState('telemetry'); // 'telemetry' | 'v2x' | 'hardware_spec'
  const [triggerStatus, setTriggerStatus] = useState(null);
  const [busyTrigger, setBusyTrigger] = useState(false);
  const [shockwavesCount, setShockwavesCount] = useState(0);
  const [lastPeak, setLastPeak] = useState(null);
  const [sessionPeakG, setSessionPeakG] = useState(null);
  const [socketOnline, setSocketOnline] = useState(socket.connected);
  const [liveFeed, setLiveFeed] = useState(null);
  const [rsuStats, setRsuStats] = useState({ latency: 3.2, packets: 18450 });
  const [mobileUrl, setMobileUrl] = useState(defaultMobileUrl);
  const [mobileInfo, setMobileInfo] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);

  const updateMobileUrl = useCallback((nextUrl) => {
    setMobileUrl(nextUrl);
    if (typeof localStorage !== 'undefined') {
      const trimmed = nextUrl.trim();
      if (trimmed) localStorage.setItem(MOBILE_URL_STORAGE_KEY, trimmed);
      else localStorage.removeItem(MOBILE_URL_STORAGE_KEY);
    }
  }, []);

  // Canvas Oscilloscope Refs (300 samples at 30 Hz = fixed 10-second rolling window on 60/120/144 Hz screens)
  const canvasRef = useRef(null);
  const knownDeviceIdsRef = useRef(new Set());
  const lastRefreshRef = useRef(0);
  const liveSampleRef = useRef(null);
  const sessionPeakRef = useRef(null);
  const waveData = useRef({
    az: new Array(300).fill(1.0),
    ax: new Array(300).fill(0.0),
    ay: new Array(300).fill(0.0),
  });

  const loadDevices = useCallback(async () => {
    try {
      const res = await api.getIoTDevices();
      const list = res.devices || [];
      setDevices(list);
      knownDeviceIdsRef.current = new Set(list.map((d) => d.id));
      setSelectedDevice((prev) => {
        if (!prev) return list[0] || null;
        return list.find((d) => d.id === prev.id) || list[0] || null;
      });
    } catch (err) {
      setTriggerStatus({ type: 'error', text: `Failed to load IoT fleet: ${err.message}` });
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  // Fetch initial devices
  useEffect(() => {
    let active = true;
    api.getIoTDevices()
      .then((res) => {
        if (!active) return;
        const list = res.devices || [];
        setDevices(list);
        knownDeviceIdsRef.current = new Set(list.map((d) => d.id));
        setSelectedDevice((prev) => (prev ? list.find((d) => d.id === prev.id) || list[0] || null : list[0] || null));
      })
      .catch((err) => {
        if (active) setTriggerStatus({ type: 'error', text: `Failed to load IoT fleet: ${err.message}` });
      })
      .finally(() => {
        if (active) setLoadingDevices(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Fetch backend-provided reachable mobile URL (PUBLIC_BACKEND_URL HTTPS tunnel / Railway, or LAN IP)
  useEffect(() => {
    let active = true;
    api.getIoTMobileInfo?.()
      ?.then((info) => {
        if (!active || !info) return;
        setMobileInfo(info);
        if (info.publicMobileUrl) {
          setMobileUrl((curr) => {
            const isStaleQuickTunnel = (() => {
              try {
                return new URL(curr).hostname.endsWith('.trycloudflare.com') && curr !== info.publicMobileUrl;
              } catch {
                return false;
              }
            })();
            if (!isUrlUnreachableFromPhone(curr) && !isStaleQuickTunnel) return curr;
            if (typeof localStorage !== 'undefined') {
              localStorage.setItem(MOBILE_URL_STORAGE_KEY, info.publicMobileUrl);
            }
            return info.publicMobileUrl;
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Generate local offline QR code only when mobileUrl is actually reachable from a phone
  useEffect(() => {
    let active = true;
    const trimmed = mobileUrl.trim();
    if (!trimmed || isUrlUnreachableFromPhone(trimmed)) {
      return () => {
        active = false;
      };
    }
    QRCode.toDataURL(trimmed, {
      width: 148,
      margin: 1,
      color: { dark: '#030b18', light: '#ffffff' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [mobileUrl]);

  // Socket.IO listeners for live smartphone, OBU, and simulator events
  useEffect(() => {
    function maybeRefreshFleet(deviceId) {
      const now = Date.now();
      if (!deviceId) return;
      if (!knownDeviceIdsRef.current.has(deviceId) || now - lastRefreshRef.current > 4000) {
        lastRefreshRef.current = now;
        loadDevices();
      }
    }

    function injectSpike(peakG) {
      const clamped = Math.min(4.1, Math.max(0.2, Number(peakG) || 1.0));
      const az = waveData.current.az;
      const len = az.length;
      // Wide, crisp spike (~0.5s at 30 Hz) so peaks are unmistakable even at a glance
      const profile = [0.18, 0.35, 0.58, 0.82, 1.0, 0.94, 0.78, 0.6, 0.44, 0.3, 0.2, 0.12];
      for (let i = 0; i < profile.length; i++) {
        const idx = len - profile.length + i;
        if (idx >= 0) {
          az[idx] = Math.max(az[idx], 1.0 + (clamped - 1.0) * profile[i]);
        }
      }
      if (!sessionPeakRef.current || clamped > sessionPeakRef.current) {
        sessionPeakRef.current = Number(clamped.toFixed(2));
        setSessionPeakG(sessionPeakRef.current);
      }
    }

    function onConnect() { setSocketOnline(true); }
    function onDisconnect() { setSocketOnline(false); }

    function onIoTTelemetry(data) {
      if (!data?.accel) return;
      const ax = Number(data.accel.x ?? 0);
      const ay = Number(data.accel.y ?? 0);
      const azRaw = Number(data.accel.z ?? 1.0);
      const peakG = Number(data.peakG ?? Math.hypot(ax, ay, azRaw));
      const displayZ = Math.min(4.1, Math.max(0.0, peakG > Math.abs(azRaw) ? peakG : Math.abs(azRaw)));

      liveSampleRef.current = {
        ax: Math.max(-2, Math.min(2, ax)),
        ay: Math.max(-2, Math.min(2, ay)),
        az: displayZ,
        ts: Date.now(),
        deviceId: data.deviceId || 'EDGE-DEVICE',
        source: data.source || 'iot',
      };

      if (peakG >= 1.55) {
        injectSpike(peakG);
      }

      setLiveFeed({
        deviceId: data.deviceId || 'EDGE-DEVICE',
        source: data.source || 'iot',
        peakG: Number(peakG.toFixed(2)),
        ts: Date.now(),
      });

      maybeRefreshFleet(data.deviceId);
    }

    function onIoTBump(data) {
      const peakG = Number(data?.peakG ?? 2.85);
      const src = sourceLabel(data?.source);
      setShockwavesCount((prev) => prev + 1);
      setLastPeak({
        peakG: Number(peakG.toFixed(2)),
        deviceId: data?.deviceId || 'UNKNOWN',
        source: data?.source || 'iot',
        reportId: data?.report?.id || null,
      });
      injectSpike(peakG);
      setTriggerStatus({
        type: 'success',
        text: `[${src}] Shockwave ${peakG.toFixed(2)}g from ${data?.deviceId || 'device'} — Report ${data?.report?.id || 'NEW'}`,
      });
      maybeRefreshFleet(data?.deviceId);
    }

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('iot:telemetry', onIoTTelemetry);
    socket.on('iot:bump', onIoTBump);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('iot:telemetry', onIoTTelemetry);
      socket.off('iot:bump', onIoTBump);
    };
  }, [loadDevices]);

  // Fixed 30 Hz time-base Oscilloscope Waveform Loop (10-second window on any refresh rate)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let animId;
    let lastSampleAt = performance.now();
    const SAMPLE_INTERVAL_MS = 33.3;

    const advanceSample = () => {
      const now = Date.now();
      const live = liveSampleRef.current;
      const useLive = live && now - live.ts < 1400;

      const noise = () => (Math.random() - 0.5) * 0.05;
      const prevAz = waveData.current.az[waveData.current.az.length - 1] || 1.0;
      const prevAx = waveData.current.ax[waveData.current.ax.length - 1] || 0.0;
      const prevAy = waveData.current.ay[waveData.current.ay.length - 1] || 0.0;

      const targetAz = useLive ? live.az : 1.0;
      const targetAx = useLive ? live.ax : 0.0;
      const targetAy = useLive ? live.ay : 0.0;

      const nextAz = useLive
        ? prevAz + (targetAz - prevAz) * 0.55 + noise() * 0.35
        : 1.0 + (prevAz - 1.0) * 0.86 + noise();
      const nextAx = useLive
        ? prevAx + (targetAx - prevAx) * 0.55 + noise() * 0.25
        : noise() * 0.4;
      const nextAy = useLive
        ? prevAy + (targetAy - prevAy) * 0.55 + noise() * 0.25
        : noise() * 0.35;

      waveData.current.az.shift();
      waveData.current.az.push(nextAz);
      waveData.current.ax.shift();
      waveData.current.ax.push(nextAx);
      waveData.current.ay.shift();
      waveData.current.ay.push(nextAy);
    };

    const render = (ts) => {
      const w = canvas.width;
      const h = canvas.height;
      if (ts - lastSampleAt >= SAMPLE_INTERVAL_MS) {
        const steps = Math.min(4, Math.floor((ts - lastSampleAt) / SAMPLE_INTERVAL_MS));
        for (let s = 0; s < steps; s++) advanceSample();
        lastSampleAt = ts;
      }

      // Clear Canvas
      ctx.fillStyle = '#061325';
      ctx.fillRect(0, 0, w, h);

      // Draw Grid Lines
      ctx.strokeStyle = '#0d2847';
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 30) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let y = 0; y < h; y += 25) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      // 0g = h - 24, 4.2g = 24
      const mapGtoY = (g) => {
        const clamped = Math.min(4.2, Math.max(-0.5, g));
        return h - 24 - ((clamped / 4.2) * (h - 48));
      };
      const thresholdY = mapGtoY(2.2);

      ctx.strokeStyle = 'rgba(255, 71, 87, 0.6)';
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(0, thresholdY);
      ctx.lineTo(w, thresholdY);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = '10px monospace';
      ctx.fillStyle = '#ff7182';
      ctx.fillText('2.2g POTHOLE TRIGGER THRESHOLD', 12, thresholdY - 6);

      // Baseline 1.0g line
      const baselineY = mapGtoY(1.0);
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.25)';
      ctx.beginPath();
      ctx.moveTo(0, baselineY);
      ctx.lineTo(w, baselineY);
      ctx.stroke();
      ctx.fillStyle = '#7c9bbd';
      ctx.fillText('1.0g Earth Gravity Baseline · 10s Rolling Window', 12, baselineY + 14);

      if (sessionPeakRef.current && sessionPeakRef.current > 1.15) {
        const peakY = mapGtoY(sessionPeakRef.current);
        ctx.strokeStyle = 'rgba(255, 215, 0, 0.55)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(0, peakY);
        ctx.lineTo(w, peakY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#ffd700';
        ctx.fillText(`PEAK HOLD: ${sessionPeakRef.current.toFixed(2)}g`, w - 140, Math.max(14, peakY - 5));
      }

      const drawChannel = (dataArray, color, lineWidth = 2) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        const step = w / (dataArray.length - 1);
        for (let i = 0; i < dataArray.length; i++) {
          const x = i * step;
          const y = mapGtoY(dataArray[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      };

      drawChannel(waveData.current.ax, '#00ff88', 1.5);
      drawChannel(waveData.current.ay, '#ffd700', 1.5);

      const currentAz = waveData.current.az[waveData.current.az.length - 1];
      const azColor = currentAz >= 2.2 ? '#ff3838' : '#00e5ff';
      drawChannel(waveData.current.az, azColor, 2.5);

      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animId);
  }, [activeTab]);

  // Periodic RSU telemetry snapshot
  useEffect(() => {
    const timer = setInterval(async () => {
      try {
        const res = await api.getIoTTelemetry();
        if (res.rsuLatencyMs) {
          setRsuStats({
            latency: res.rsuLatencyMs,
            packets: res.v2xPacketsDeliveredTotal,
          });
        }
      } catch {
        // ignore transient poll failures
      }
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  const fleetCounts = useMemo(() => {
    const online = devices.filter((d) => d.status === 'online').length;
    const obus = devices.filter((d) => d.type === 'OBU' || d.type === 'OBU_CV').length;
    const rsus = devices.filter((d) => d.type === 'RSU').length;
    const mobiles = devices.filter((d) => d.type === 'MOBILE').length;
    return { online, obus, rsus, mobiles };
  }, [devices]);

  const handleTriggerBump = async (peakG = 2.85, type = 'Deep Pothole') => {
    setBusyTrigger(true);
    setTriggerStatus({ type: 'loading', text: `Transmitting synthetic shockwave (${peakG.toFixed(2)}g)...` });
    try {
      const res = await api.simulateIoTBump({
        deviceId: selectedDevice?.id || 'OBU-ESP32-KOL-01',
        peakG,
        defectType: type,
      });
      setTriggerStatus({
        type: 'success',
        text: `[SIMULATED] ${res.message} — Report ${res.report?.id || 'LOGGED'} (${res.merged ? 'deduplicated' : 'created'}).`,
      });
      loadDevices();
    } catch (err) {
      setTriggerStatus({ type: 'error', text: `Failed to trigger: ${err.message}` });
    } finally {
      setBusyTrigger(false);
    }
  };

  const handleCopyMobileUrl = async () => {
    try {
      await navigator.clipboard.writeText(mobileUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      setCopiedUrl(false);
    }
  };

  const urlWarning = mobileUrlWarning(mobileUrl);
  const qrBlocked = isUrlUnreachableFromPhone(mobileUrl.trim());

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Top Header Banner */}
      <div
        style={{
          background: 'linear-gradient(135deg, #07192f 0%, #050e1c 100%)',
          padding: '20px 24px',
          borderRadius: 14,
          border: '1px solid #14406d',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 16,
          boxShadow: '0 8px 32px rgba(0, 0, 0, 0.45)',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 22 }}>📡</span>
            <h2 style={{ margin: 0, color: '#eaf4ff', fontSize: 20, letterSpacing: '0.5px' }}>
              Connected IoT Hardware &amp; Edge Telemetry Hub
            </h2>
            <span
              style={{
                fontSize: 11,
                background: '#00e5ff22',
                color: '#00e5ff',
                padding: '3px 10px',
                borderRadius: 20,
                border: '1px solid #00e5ff55',
                fontWeight: 700,
              }}
            >
              ETSI-ITS-G5 / C-V2X + W3C DEVICEMOTION
            </span>
          </div>
          <p style={{ margin: 0, color: '#7c9bbd', fontSize: 13 }}>
            Real-time oscilloscope driven by connected smartphones, ESP32/SAE J2735 OBUs, and synthetic test triggers through the same Socket.IO &amp; Redis dedupe pipeline.
          </p>
        </div>

        {/* Tab Navigation */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {[
            { id: 'telemetry', label: 'Live Sensor Oscilloscope' },
            { id: 'v2x', label: 'V2X Packet Inspector' },
            { id: 'hardware_spec', label: 'Hardware Pinout Spec' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                border: `1px solid ${activeTab === tab.id ? '#00e5ff' : '#1b4168'}`,
                background: activeTab === tab.id ? '#00e5ff' : 'rgba(7, 24, 45, 0.7)',
                color: activeTab === tab.id ? '#030b18' : '#8ab2d6',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* KPI Telemetry Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14 }}>
        <div style={{ background: '#07182d', border: '1px solid #13395d', borderRadius: 10, padding: '14px 18px' }}>
          <div style={{ color: '#7c9bbd', fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
            Connected Edge Hardware
          </div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#00e5ff', marginTop: 4 }}>
            {loadingDevices ? '—' : `${fleetCounts.online} Online / ${devices.length} Total`}
          </div>
          <div style={{ color: '#00ff88', fontSize: 11, marginTop: 4 }}>
            {loadingDevices
              ? 'Loading registry…'
              : `${fleetCounts.obus} OBUs · ${fleetCounts.rsus} RSU · ${fleetCounts.mobiles} Mobile`}
          </div>
        </div>

        <div style={{ background: '#07182d', border: '1px solid #13395d', borderRadius: 10, padding: '14px 18px' }}>
          <div style={{ color: '#7c9bbd', fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
            Shockwaves Logged (Session)
          </div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#ff4757', marginTop: 4 }}>
            {shockwavesCount} Spike Events
          </div>
          <div style={{ color: '#ff7182', fontSize: 11, marginTop: 4 }}>
            {lastPeak
              ? `Last: ${lastPeak.peakG.toFixed(2)}g (${lastPeak.deviceId})`
              : 'Trigger button or shake phone'}
          </div>
        </div>

        <div style={{ background: '#07182d', border: '1px solid #13395d', borderRadius: 10, padding: '14px 18px' }}>
          <div style={{ color: '#7c9bbd', fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
            DSRC / C-V2X Packet Latency
          </div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#00ff88', marginTop: 4 }}>
            {rsuStats.latency} ms
          </div>
          <div style={{ color: '#7c9bbd', fontSize: 11, marginTop: 4 }}>
            P50 edge broadcast to vehicles
          </div>
        </div>

        <div style={{ background: '#07182d', border: '1px solid #13395d', borderRadius: 10, padding: '14px 18px' }}>
          <div style={{ color: '#7c9bbd', fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
            V2X Packets Exchanged
          </div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#00e5ff', marginTop: 4 }}>
            {rsuStats.packets.toLocaleString()}
          </div>
          <div style={{ color: '#00ff88', fontSize: 11, marginTop: 4 }}>
            ETSI DENM &amp; CAM format
          </div>
        </div>
      </div>

      {/* Main Tab Content */}
      {activeTab === 'telemetry' && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'stretch' }}>
          {/* Oscilloscope Panel */}
          <div
            style={{
              flex: '1.7 1 460px',
              minWidth: 0,
              background: '#040d1a',
              border: '1px solid #113353',
              borderRadius: 12,
              padding: 18,
              boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h3 style={{ margin: 0, color: '#eaf4ff', fontSize: 16 }}>
                  Live 6-DOF IMU Vibration &amp; Accelerometer Waveform
                </h3>
                <span style={{ fontSize: 11, color: '#7c9bbd' }}>
                  Active Target: {selectedDevice?.id || 'OBU-ESP32-KOL-01'}
                  {liveFeed ? ` · Live Feed: ${sourceLabel(liveFeed.source)} (${liveFeed.deviceId}, ${liveFeed.peakG.toFixed(2)}g)` : ' · Idle 1.0g baseline'}
                </span>
              </div>

              <div style={{ display: 'flex', gap: 10, fontSize: 11, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: socketOnline ? 'rgba(0,255,136,0.14)' : 'rgba(245,158,11,0.18)', color: socketOnline ? '#00ff88' : '#fcd34d', border: `1px solid ${socketOnline ? '#00ff8855' : '#f59e0b'}` }}>
                  {socketOnline ? 'WS: LIVE' : 'WS: RECONNECTING'}
                </span>
                {sessionPeakG !== null && (
                  <button
                    type="button"
                    onClick={() => { sessionPeakRef.current = null; setSessionPeakG(null); }}
                    style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: 'rgba(255,215,0,0.14)', color: '#ffd700', border: '1px solid #ffd70066', cursor: 'pointer' }}
                    title="Click to reset peak hold"
                  >
                    Peak {sessionPeakG.toFixed(2)}g ✕
                  </button>
                )}
                <span style={{ color: '#00e5ff', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 8, height: 8, background: '#00e5ff', borderRadius: '50%' }}></span>
                  Az
                </span>
                <span style={{ color: '#00ff88', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 8, height: 8, background: '#00ff88', borderRadius: '50%' }}></span>
                  Ax
                </span>
                <span style={{ color: '#ffd700', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 8, height: 8, background: '#ffd700', borderRadius: '50%' }}></span>
                  Ay
                </span>
              </div>
            </div>

            <div style={{ position: 'relative', width: '100%', height: 260, borderRadius: 8, overflow: 'hidden' }}>
              <canvas
                ref={canvasRef}
                width={700}
                height={260}
                style={{ width: '100%', height: '100%', display: 'block' }}
              />
            </div>

            {/* Synthetic Test Trigger Buttons */}
            <div>
              <div style={{ color: '#7c9bbd', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', marginBottom: 8 }}>
                Interactive Sensor Packet Injector (Tests Live Ingestion Pipeline)
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button
                  disabled={busyTrigger}
                  onClick={() => handleTriggerBump(2.85, 'Deep Pothole')}
                  style={{
                    background: 'rgba(255, 71, 87, 0.2)',
                    color: '#ff4757',
                    border: '1px solid #ff4757',
                    padding: '8px 14px',
                    borderRadius: 8,
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: busyTrigger ? 'not-allowed' : 'pointer',
                    opacity: busyTrigger ? 0.6 : 1,
                  }}
                >
                  Simulate ESP32 Pothole Strike (2.85g)
                </button>

                <button
                  disabled={busyTrigger}
                  onClick={() => handleTriggerBump(3.6, 'Severe Surface Cavity')}
                  style={{
                    background: 'rgba(255, 157, 77, 0.2)',
                    color: '#ff9d4d',
                    border: '1px solid #ff9d4d',
                    padding: '8px 14px',
                    borderRadius: 8,
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: busyTrigger ? 'not-allowed' : 'pointer',
                    opacity: busyTrigger ? 0.6 : 1,
                  }}
                >
                  High-G Severe Fracture (3.60g)
                </button>

                <button
                  disabled={busyTrigger}
                  onClick={() => handleTriggerBump(2.1, 'Road Depression')}
                  style={{
                    background: 'rgba(0, 229, 255, 0.15)',
                    color: '#00e5ff',
                    border: '1px solid #00e5ff',
                    padding: '8px 14px',
                    borderRadius: 8,
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: busyTrigger ? 'not-allowed' : 'pointer',
                    opacity: busyTrigger ? 0.6 : 1,
                  }}
                >
                  Minor Road Depression (2.10g)
                </button>
              </div>

              {triggerStatus && (
                <div
                  role={triggerStatus.type === 'error' ? 'alert' : 'status'}
                  style={{
                    marginTop: 10,
                    padding: '8px 12px',
                    borderRadius: 6,
                    fontSize: 12,
                    background: triggerStatus.type === 'error' ? '#3d1217' : '#07281f',
                    color: triggerStatus.type === 'error' ? '#ff7182' : '#00ff88',
                    border: `1px solid ${triggerStatus.type === 'error' ? '#ff3838' : '#00ff88'}`,
                  }}
                >
                  {triggerStatus.text}
                </div>
              )}
            </div>
          </div>

          {/* Connected Device Fleet + Live Phone QR Linker */}
          <div
            style={{
              flex: '1 1 330px',
              minWidth: 0,
              background: '#07182d',
              border: '1px solid #13395d',
              borderRadius: 12,
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, color: '#eaf4ff', fontSize: 16 }}>IoT Hardware Fleet</h3>
              <span style={{ fontSize: 11, color: '#00ff88', fontWeight: 700 }}>
                {fleetCounts.online} ONLINE
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 290, overflowY: 'auto' }}>
              {loadingDevices && (
                <div style={{ fontSize: 12, color: '#7c9bbd', padding: 10 }}>Loading connected IoT devices…</div>
              )}
              {!loadingDevices && devices.length === 0 && (
                <div style={{ fontSize: 12, color: '#ff7182', padding: 10 }}>
                  No IoT devices returned from gateway (`/api/iot/devices`).
                </div>
              )}
              {devices.map((d) => (
                <div
                  key={d.id}
                  onClick={() => setSelectedDevice(d)}
                  style={{
                    background: selectedDevice?.id === d.id ? '#0d2847' : '#051222',
                    border: `1px solid ${selectedDevice?.id === d.id ? '#00e5ff' : '#143152'}`,
                    borderRadius: 8,
                    padding: '10px 12px',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div>
                      <div style={{ fontWeight: 700, color: '#eaf4ff', fontSize: 12.5 }}>{d.name}</div>
                      <div style={{ fontSize: 10.5, color: '#7c9bbd', fontFamily: 'monospace', marginTop: 2 }}>
                        ID: {d.id} · FW: {d.firmware}
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: 10,
                        padding: '2px 8px',
                        borderRadius: 10,
                        background: d.status === 'online' ? '#00ff8822' : '#ff9d4d22',
                        color: d.status === 'online' ? '#00ff88' : '#ff9d4d',
                        border: `1px solid ${d.status === 'online' ? '#00ff88' : '#ff9d4d'}`,
                        fontWeight: 700,
                        flexShrink: 0,
                      }}
                    >
                      {d.status.toUpperCase()}
                    </span>
                  </div>

                  <div style={{ marginTop: 6, fontSize: 11, color: '#8bb2d6', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    {d.batteryPct !== null && d.batteryPct !== undefined && <span>Battery: {d.batteryPct}%</span>}
                    <span>{d.location?.locality || 'Live'}, {d.location?.city || 'Kolkata'}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Connect Real Smartphone (QR Code + Live Editable URL) */}
            <div
              style={{
                marginTop: 'auto',
                background: '#041021',
                border: '1px dashed #1c456f',
                borderRadius: 10,
                padding: 12,
                display: 'flex',
                gap: 12,
                alignItems: 'center',
                flexWrap: 'wrap',
              }}
            >
              {!qrBlocked && mobileUrl.trim() && qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="Scan to open RoadGuard Mobile Capture"
                  style={{ width: 96, height: 96, borderRadius: 6, background: '#fff', flexShrink: 0 }}
                />
              ) : (
                <div
                  role="alert"
                  style={{
                    width: 96,
                    height: 96,
                    borderRadius: 6,
                    background: 'rgba(255, 71, 87, 0.14)',
                    border: '1px solid #ff4757',
                    color: '#ff9aa4',
                    fontSize: 9.5,
                    fontWeight: 800,
                    display: 'grid',
                    placeItems: 'center',
                    textAlign: 'center',
                    padding: 6,
                    flexShrink: 0,
                    lineHeight: 1.3,
                  }}
                >
                  NOT SCANNABLE
                  <br />
                  (LOCALHOST)
                </div>
              )}
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ fontWeight: 700, color: '#13ddf5', fontSize: 12, marginBottom: 4 }}>
                  Link Real Smartphone (Live Graph Peak)
                </div>
                <p style={{ margin: '0 0 8px 0', fontSize: 11, color: '#7c9bbd', lineHeight: 1.4 }}>
                  Scan the QR code on your phone to stream real accelerometer peaks to this oscilloscope and log live reports.
                </p>
                <input
                  aria-label="Mobile capture URL"
                  value={mobileUrl}
                  onChange={(e) => updateMobileUrl(e.target.value)}
                  placeholder="https://your-tunnel-or-railway-url/mobile.html"
                  style={{
                    width: '100%',
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: `1px solid ${qrBlocked ? '#ff4757' : '#1c456f'}`,
                    background: '#061528',
                    color: '#cfe4ff',
                    fontSize: 11,
                    fontFamily: 'monospace',
                    marginBottom: 8,
                  }}
                />
                {urlWarning && (
                  <div style={{ fontSize: 10.5, color: '#ffcf9d', marginBottom: 6, lineHeight: 1.35 }}>
                    {urlWarning}
                  </div>
                )}
                {!urlWarning && mobileUrl.includes('.trycloudflare.com') && (
                  <div style={{ fontSize: 10.5, color: '#94a3b8', marginBottom: 6, lineHeight: 1.35 }}>
                    Temporary Cloudflare Quick Tunnel — expires after idle/sleep. Deploy backend to Railway for a permanent QR URL.
                  </div>
                )}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <a
                    href={mobileUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      display: 'inline-block',
                      background: '#13ddf5',
                      color: '#030b18',
                      padding: '6px 10px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontWeight: 800,
                      textDecoration: 'none',
                    }}
                  >
                    Open Capture Page
                  </a>
                  <button
                    type="button"
                    onClick={handleCopyMobileUrl}
                    style={{
                      background: 'transparent',
                      color: '#cfe4ff',
                      border: '1px solid #2e5c8c',
                      padding: '6px 10px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {copiedUrl ? 'Copied' : 'Copy URL'}
                  </button>
                  {mobileInfo?.publicMobileUrl && mobileUrl !== mobileInfo.publicMobileUrl && (
                    <button
                      type="button"
                      onClick={() => updateMobileUrl(mobileInfo.publicMobileUrl)}
                      style={{
                        background: 'rgba(0, 255, 157, 0.14)',
                        color: '#6ee7b7',
                        border: '1px solid #10b981',
                        padding: '6px 10px',
                        borderRadius: 6,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Use Active Tunnel
                    </button>
                  )}
                  {mobileInfo?.lanMobileUrl && mobileUrl !== mobileInfo.lanMobileUrl && (
                    <button
                      type="button"
                      onClick={() => updateMobileUrl(mobileInfo.lanMobileUrl)}
                      style={{
                        background: 'transparent',
                        color: '#9fc0e0',
                        border: '1px solid #2e5c8c',
                        padding: '6px 10px',
                        borderRadius: 6,
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Use LAN IP
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab: V2X Packet Inspector */}
      {activeTab === 'v2x' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 18 }}>
          <div style={{ background: '#07182d', border: '1px solid #13395d', borderRadius: 12, padding: 18 }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#eaf4ff', fontSize: 16 }}>
              ETSI EN 302 637-3 DENM (Decentralized Hazard Advisory)
            </h3>
            <pre
              style={{
                background: '#040d1a',
                border: '1px solid #102d4b',
                borderRadius: 8,
                padding: 14,
                color: '#00e5ff',
                fontSize: 11.5,
                fontFamily: 'monospace',
                margin: 0,
                lineHeight: 1.5,
                overflowX: 'auto',
              }}
            >
{`{
  "header": {
    "protocolVersion": 2,
    "messageID": 1, // DENM
    "stationID": 1048201 // ROADGUARD_RSU_KOLKATA_04
  },
  "denm": {
    "management": {
      "actionID": { "originatingStationID": 1048201, "sequenceNumber": 482 },
      "detectionTime": 1795872600124,
      "referenceTime": 1795872600125,
      "eventPosition": {
        "latitude": 22.5358000,
        "longitude": 88.3982000,
        "altitude": 12.4
      },
      "validityDuration": 3600,
      "transmissionInterval": 100 // 10 Hz broadcast
    },
    "situation": {
      "informationQuality": 7,
      "eventType": {
        "causeCode": 91, // Obstacle on road
        "subCauseCode": 1 // Deep Pothole (D00)
      }
    },
    "location": {
      "traces": [
        { "tracePosition": { "deltaLatitude": 0, "deltaLongitude": 0 } }
      ],
      "roadClass": "UrbanArterial"
    }
  }
}`}
            </pre>
          </div>

          <div style={{ background: '#07182d', border: '1px solid #13395d', borderRadius: 12, padding: 18 }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#eaf4ff', fontSize: 16 }}>
              ETSI EN 302 637-2 CAM (Cooperative Awareness Message)
            </h3>
            <pre
              style={{
                background: '#040d1a',
                border: '1px solid #102d4b',
                borderRadius: 8,
                padding: 14,
                color: '#00ff88',
                fontSize: 11.5,
                fontFamily: 'monospace',
                margin: 0,
                lineHeight: 1.5,
                overflowX: 'auto',
              }}
            >
{`{
  "header": {
    "protocolVersion": 2,
    "messageID": 2, // CAM
    "stationID": 204192 // OBU_ESP32_KOL_01
  },
  "cam": {
    "basicContainer": {
      "stationType": 5, // Passenger Car
      "referencePosition": {
        "latitude": 22.5265000,
        "longitude": 88.3654000,
        "altitude": 9.2
      }
    },
    "highFrequencyContainer": {
      "heading": 182.4,
      "speed": { "speedValue": 4850 }, // 48.5 km/h
      "longitudinalAcceleration": { "value": -12 },
      "verticalAcceleration": { "value": 285 }, // 2.85g Pothole Jolt
      "curvature": { "value": 0 }
    }
  }
}`}
            </pre>
          </div>
        </div>
      )}

      {/* Tab: Hardware Pinout Spec */}
      {activeTab === 'hardware_spec' && (
        <div
          style={{
            background: '#07182d',
            border: '1px solid #13395d',
            borderRadius: 12,
            padding: 20,
            color: '#eaf4ff',
          }}
        >
          <h3 style={{ margin: '0 0 12px 0', fontSize: 16 }}>
            Production Hardware Wiring &amp; Microcontroller Pinout (ESP32-S3 + MPU-6050 + NEO-M8N)
          </h3>
          <p style={{ color: '#7c9bbd', fontSize: 13, lineHeight: 1.6, marginBottom: 16 }}>
            The physical RoadGuard On-Board Unit (OBU) uses an ESP32-S3 microcontroller coupled with an
            MPU-6050 6-DOF IMU accelerometer/gyroscope over I2C and a u-blox NEO-M8N GNSS GPS module over UART.
          </p>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 16,
            }}
          >
            <div style={{ background: '#040d1a', border: '1px solid #112d4a', borderRadius: 8, padding: 14 }}>
              <div style={{ fontWeight: 700, color: '#00e5ff', marginBottom: 8 }}>
                MPU-6050 (6-DOF IMU) to ESP32 Pinout
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#9bb8d7', lineHeight: 1.8 }}>
                <li><code>VCC</code> → 3.3V Pin</li>
                <li><code>GND</code> → Common Ground</li>
                <li><code>SCL</code> → GPIO 22 (I2C Clock)</li>
                <li><code>SDA</code> → GPIO 21 (I2C Data)</li>
                <li><code>INT</code> → GPIO 19 (Hardware Motion Interrupt)</li>
              </ul>
            </div>

            <div style={{ background: '#040d1a', border: '1px solid #112d4a', borderRadius: 8, padding: 14 }}>
              <div style={{ fontWeight: 700, color: '#00ff88', marginBottom: 8 }}>
                NEO-M8N GNSS (GPS) to ESP32 Pinout
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#9bb8d7', lineHeight: 1.8 }}>
                <li><code>VCC</code> → 5.0V / 3.3V Pin</li>
                <li><code>GND</code> → Common Ground</li>
                <li><code>TX</code> → GPIO 16 (Hardware Serial RX2)</li>
                <li><code>RX</code> → GPIO 17 (Hardware Serial TX2)</li>
                <li><code>PPS</code> → GPIO 18 (Timepulse 1-Hz Sync)</li>
              </ul>
            </div>

            <div style={{ background: '#040d1a', border: '1px solid #112d4a', borderRadius: 8, padding: 14 }}>
              <div style={{ fontWeight: 700, color: '#ffd700', marginBottom: 8 }}>
                HTTP Telemetry &amp; Stream Endpoints
              </div>
              <p style={{ margin: '0 0 6px 0', fontSize: 12, color: '#9bb8d7' }}>
                Post raw sensor waveforms or SAE J2735 OBU packets directly to RoadGuard:
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <code style={{ fontSize: 11, color: '#00e5ff', background: '#020710', padding: '4px 6px', borderRadius: 4 }}>
                  POST /api/iot/ingest
                </code>
                <code style={{ fontSize: 11, color: '#00ff88', background: '#020710', padding: '4px 6px', borderRadius: 4 }}>
                  POST /api/telemetry/obu
                </code>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
