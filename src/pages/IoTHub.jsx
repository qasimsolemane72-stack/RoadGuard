import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { socket } from '../api/socket';

export default function IoTHub() {
  const [devices, setDevices] = useState([]);
  const [selectedDevice, setSelectedDevice] = useState(null);
  const [activeTab, setActiveTab] = useState('telemetry'); // 'telemetry' | 'v2x' | 'hardware_spec'
  const [triggerStatus, setTriggerStatus] = useState(null);
  const [shockwavesCount, setShockwavesCount] = useState(3);
  const [rsuStats, setRsuStats] = useState({ latency: 3.2, packets: 18450 });

  // Canvas Oscilloscope Refs
  const canvasRef = useRef(null);
  const waveData = useRef({
    az: new Array(120).fill(1.0),
    ax: new Array(120).fill(0.0),
    ay: new Array(120).fill(0.0),
    currentZPeak: 1.02,
  });

  // Fetch initial devices
  useEffect(() => {
    async function load() {
      try {
        const res = await api.getIoTDevices();
        setDevices(res.devices || []);
        if (res.devices && res.devices.length > 0) {
          setSelectedDevice(res.devices[0]);
        }
      } catch (err) {
        console.error('Failed to load IoT devices:', err);
      }
    }
    load();
  }, []);

  // Socket.IO event listeners for live IoT bumps and telemetry
  useEffect(() => {
    function onIoTTelemetry(data) {
      if (data.accel) {
        waveData.current.currentZPeak = Math.abs(data.accel.z);
        if (data.isBump) {
          setShockwavesCount((prev) => prev + 1);
          setTriggerStatus({
            type: 'success',
            text: `Impact detected from ${data.deviceId}! Peak: ${data.accel.z.toFixed(2)}g`,
          });
        }
      }
    }

    function onIoTBump(data) {
      setShockwavesCount((prev) => prev + 1);
      waveData.current.currentZPeak = data.peakG;
      setTriggerStatus({
        type: 'success',
        text: `Hardware shockwave (> ${data.peakG}g) registered by ${data.deviceId}! Report ID: ${data.report?.id || 'NEW'}`,
      });
      // Inject spike into oscilloscope wave
      for (let i = 0; i < 6; i++) {
        waveData.current.az[waveData.current.az.length - 1 - i] = data.peakG * (1 - i * 0.15);
      }
    }

    socket.on('iot:telemetry', onIoTTelemetry);
    socket.on('iot:bump', onIoTBump);

    return () => {
      socket.off('iot:telemetry', onIoTTelemetry);
      socket.off('iot:bump', onIoTBump);
    };
  }, []);

  // 60 FPS Canvas Oscilloscope Waveform Animation Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    let animId;

    const render = () => {
      const w = canvas.width;
      const h = canvas.height;

      // Advance wave data with micro-jitter
      const noise = () => (Math.random() - 0.5) * 0.08;
      const prevAz = waveData.current.az[waveData.current.az.length - 1] || 1.0;
      // Decay back to 1.0g baseline
      const nextAz = 1.0 + (prevAz - 1.0) * 0.88 + noise();
      const nextAx = noise() * 0.6;
      const nextAy = noise() * 0.5;

      waveData.current.az.shift();
      waveData.current.az.push(nextAz);
      waveData.current.ax.shift();
      waveData.current.ax.push(nextAx);
      waveData.current.ay.shift();
      waveData.current.ay.push(nextAy);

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

      // Draw Threshold Line at 2.2g
      // 0g = h - 20, 1g = h/2, 3g = 20
      const mapGtoY = (g) => h - 30 - ((g / 4.0) * (h - 60));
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
      ctx.fillText('⚠ 2.2g POTHOLE TRIGGER THRESHOLD', 12, thresholdY - 6);

      // Baseline 1.0g line
      const baselineY = mapGtoY(1.0);
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.25)';
      ctx.beginPath();
      ctx.moveTo(0, baselineY);
      ctx.lineTo(w, baselineY);
      ctx.stroke();
      ctx.fillStyle = '#7c9bbd';
      ctx.fillText('1.0g Earth Gravity Baseline', 12, baselineY + 14);

      // Helper to draw a line graph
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

      // Draw Ax (Green), Ay (Yellow), Az (Cyan/Red)
      drawChannel(waveData.current.ax, '#00ff88', 1.5);
      drawChannel(waveData.current.ay, '#ffd700', 1.5);

      // Az channel (highlight red if > 2.0g)
      const currentAz = waveData.current.az[waveData.current.az.length - 1];
      const azColor = currentAz > 2.0 ? '#ff3838' : '#00e5ff';
      drawChannel(waveData.current.az, azColor, 2.5);

      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animId);
  }, [activeTab]);

  // Periodic simulated telemetry tick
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
        // silent fallback
      }
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  // Simulate hardware bump trigger
  const handleTriggerBump = async (peakG = 2.85, type = 'Deep Pothole') => {
    setTriggerStatus({ type: 'loading', text: `Transmitting sensor shockwave (${peakG}g)...` });
    try {
      const res = await api.simulateIoTBump({
        deviceId: selectedDevice?.id || 'OBU-ESP32-KOL-01',
        peakG,
        defectType: type,
      });
      setTriggerStatus({
        type: 'success',
        text: `Impact registered! ${res.message}. Stored in locality shard.`,
      });
    } catch (err) {
      setTriggerStatus({ type: 'error', text: `Failed to trigger: ${err.message}` });
    }
  };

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
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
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
              ETSI-ITS-G5 / C-V2X + MQTT BROKER
            </span>
          </div>
          <p style={{ margin: 0, color: '#7c9bbd', fontSize: 13 }}>
            End-to-End Cyber-Physical Edge Layer: ESP32 OBU Sensors, MPU6050 6-DOF IMU, NEO-M8N GNSS,
            5.9 GHz DSRC Roadside Units, and W3C DeviceMotion Phone Ingestion.
          </p>
        </div>

        {/* Tab Navigation */}
        <div style={{ display: 'flex', gap: 8 }}>
          {[
            { id: 'telemetry', label: '📊 Live Sensor Oscilloscope' },
            { id: 'v2x', label: '🛰 V2X Packet Inspector' },
            { id: 'hardware_spec', label: '🔧 Hardware Pinout Spec' },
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
                transition: 'all 0.15s',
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
            {devices.length || 4} Devices Online
          </div>
          <div style={{ color: '#00ff88', fontSize: 11, marginTop: 4 }}>
            ● 2 OBUs | 1 RSU | 1 Mobile Unit
          </div>
        </div>

        <div style={{ background: '#07182d', border: '1px solid #13395d', borderRadius: 10, padding: '14px 18px' }}>
          <div style={{ color: '#7c9bbd', fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
            Pothole Shockwaves Logged
          </div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#ff4757', marginTop: 4 }}>
            {shockwavesCount} Spike Events
          </div>
          <div style={{ color: '#ff7182', fontSize: 11, marginTop: 4 }}>
            ▲ Vertical acceleration &gt; 2.2g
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
            ETSI DENM &amp; CAM standard
          </div>
        </div>
      </div>

      {/* Main Tab Content */}
      {activeTab === 'telemetry' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(400px, 1.8fr) minmax(320px, 1fr)', gap: 18 }}>
          {/* Oscilloscope Panel */}
          <div
            style={{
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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, color: '#eaf4ff', fontSize: 16 }}>
                  Live 6-DOF IMU Vibration &amp; Accelerometer Waveform
                </h3>
                <span style={{ fontSize: 11, color: '#7c9bbd' }}>
                  Sampling Rate: 100 Hz | Device: {selectedDevice?.name || 'OBU-ESP32-KOL-01'}
                </span>
              </div>

              {/* Legend */}
              <div style={{ display: 'flex', gap: 14, fontSize: 11 }}>
                <span style={{ color: '#00e5ff', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 8, height: 8, background: '#00e5ff', borderRadius: '50%' }}></span>
                  Az (Vertical Impulse)
                </span>
                <span style={{ color: '#00ff88', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 8, height: 8, background: '#00ff88', borderRadius: '50%' }}></span>
                  Ax (Lateral)
                </span>
                <span style={{ color: '#ffd700', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 8, height: 8, background: '#ffd700', borderRadius: '50%' }}></span>
                  Ay (Longitudinal)
                </span>
              </div>
            </div>

            {/* Canvas */}
            <div style={{ position: 'relative', width: '100%', height: 260, borderRadius: 8, overflow: 'hidden' }}>
              <canvas
                ref={canvasRef}
                width={700}
                height={260}
                style={{ width: '100%', height: '100%', display: 'block' }}
              />
            </div>

            {/* Hardware Trigger Action Buttons */}
            <div>
              <div style={{ color: '#7c9bbd', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', marginBottom: 8 }}>
                🧪 Interactive Hardware Sensor Packet Injector (Test Live Ingestion)
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button
                  onClick={() => handleTriggerBump(2.85, 'Deep Pothole')}
                  style={{
                    background: 'rgba(255, 71, 87, 0.2)',
                    color: '#ff4757',
                    border: '1px solid #ff4757',
                    padding: '8px 14px',
                    borderRadius: 8,
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  💥 Simulate ESP32 Pothole Strike (2.85g)
                </button>

                <button
                  onClick={() => handleTriggerBump(3.6, 'Severe Surface Cavity')}
                  style={{
                    background: 'rgba(255, 157, 77, 0.2)',
                    color: '#ff9d4d',
                    border: '1px solid #ff9d4d',
                    padding: '8px 14px',
                    borderRadius: 8,
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  ⚡ High-G Severe Fracture (3.60g)
                </button>

                <button
                  onClick={() => handleTriggerBump(2.1, 'Road Depression')}
                  style={{
                    background: 'rgba(0, 229, 255, 0.15)',
                    color: '#00e5ff',
                    border: '1px solid #00e5ff',
                    padding: '8px 14px',
                    borderRadius: 8,
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  〰 Minor Road Depression (2.10g)
                </button>
              </div>

              {triggerStatus && (
                <div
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

          {/* Connected Device Fleet List */}
          <div
            style={{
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
              <span style={{ fontSize: 11, color: '#00ff88', fontWeight: 700 }}>● ALL SYSTEMS LIVE</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {devices.map((d) => (
                <div
                  key={d.id}
                  onClick={() => setSelectedDevice(d)}
                  style={{
                    background: selectedDevice?.id === d.id ? '#0d2847' : '#051222',
                    border: `1px solid ${selectedDevice?.id === d.id ? '#00e5ff' : '#143152'}`,
                    borderRadius: 8,
                    padding: '12px 14px',
                    cursor: 'pointer',
                    transition: 'all 0.15s',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontWeight: 700, color: '#eaf4ff', fontSize: 13 }}>{d.name}</div>
                      <div style={{ fontSize: 11, color: '#7c9bbd', fontFamily: 'monospace', marginTop: 2 }}>
                        ID: {d.id} • FW: {d.firmware}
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
                      }}
                    >
                      {d.status.toUpperCase()}
                    </span>
                  </div>

                  <div style={{ marginTop: 8, fontSize: 11, color: '#8bb2d6', display: 'flex', gap: 12 }}>
                    <span>🔋 Battery: {d.batteryPct}%</span>
                    <span>📍 {d.location.locality}, {d.location.city}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Connect Real Phone Banner */}
            <div
              style={{
                marginTop: 'auto',
                background: '#041021',
                border: '1px dashed #1c456f',
                borderRadius: 8,
                padding: 12,
              }}
            >
              <div style={{ fontWeight: 700, color: '#13ddf5', fontSize: 12, marginBottom: 4 }}>
                📱 Connect Your Real Smartphone (No App Install)
              </div>
              <p style={{ margin: '0 0 8px 0', fontSize: 11, color: '#7c9bbd', lineHeight: 1.4 }}>
                Open RoadGuard's Web Sensor Capture on any phone with an active browser to use your
                device's real accelerometer and GPS:
              </p>
              <a
                href="/mobile.html"
                target="_blank"
                rel="noreferrer"
                style={{
                  display: 'inline-block',
                  background: '#13ddf5',
                  color: '#030b18',
                  padding: '6px 12px',
                  borderRadius: 6,
                  fontSize: 11,
                  fontWeight: 800,
                  textDecoration: 'none',
                }}
              >
                Open Mobile Capture Page ➔
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Tab: V2X Packet Inspector */}
      {activeTab === 'v2x' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
          <div style={{ background: '#07182d', border: '1px solid #13395d', borderRadius: 12, padding: 18 }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#eaf4ff', fontSize: 16 }}>
              🛰 ETSI EN 302 637-3 DENM (Decentralized Hazard Advisory)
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
              🚗 ETSI EN 302 637-2 CAM (Cooperative Awareness Message)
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
      "verticalAcceleration": { "value": 285 }, // 2.85g Pothole Jolt!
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
            🔧 Production Hardware Wiring &amp; Microcontroller Pinout (ESP32-S3 + MPU-6050 + NEO-M8N)
          </h3>
          <p style={{ color: '#7c9bbd', fontSize: 13, lineHeight: 1.6, marginBottom: 16 }}>
            The physical RoadGuard On-Board Unit (OBU) uses an ESP32-S3 microcontroller coupled with an
            MPU-6050 6-DOF IMU accelerometer/gyroscope over I2C and a u-blox NEO-M8N GNSS GPS module over UART.
          </p>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
              gap: 16,
            }}
          >
            <div style={{ background: '#040d1a', border: '1px solid #112d4a', borderRadius: 8, padding: 14 }}>
              <div style={{ fontWeight: 700, color: '#00e5ff', marginBottom: 8 }}>
                MPU-6050 (6-DOF IMU) ➔ ESP32 Pinout
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#9bb8d7', lineHeight: 1.8 }}>
                <li><code>VCC</code> ➔ 3.3V Pin</li>
                <li><code>GND</code> ➔ Common Ground</li>
                <li><code>SCL</code> ➔ GPIO 22 (I2C Clock)</li>
                <li><code>SDA</code> ➔ GPIO 21 (I2C Data)</li>
                <li><code>INT</code> ➔ GPIO 19 (Hardware Motion Interrupt)</li>
              </ul>
            </div>

            <div style={{ background: '#040d1a', border: '1px solid #112d4a', borderRadius: 8, padding: 14 }}>
              <div style={{ fontWeight: 700, color: '#00ff88', marginBottom: 8 }}>
                NEO-M8N GNSS (GPS) ➔ ESP32 Pinout
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#9bb8d7', lineHeight: 1.8 }}>
                <li><code>VCC</code> ➔ 5.0V / 3.3V Pin</li>
                <li><code>GND</code> ➔ Common Ground</li>
                <li><code>TX</code> ➔ GPIO 16 (Hardware Serial RX2)</li>
                <li><code>RX</code> ➔ GPIO 17 (Hardware Serial TX2)</li>
                <li><code>PPS</code> ➔ GPIO 18 (Timepulse 1-Hz Sync)</li>
              </ul>
            </div>

            <div style={{ background: '#040d1a', border: '1px solid #112d4a', borderRadius: 8, padding: 14 }}>
              <div style={{ fontWeight: 700, color: '#ffd700', marginBottom: 8 }}>
                HTTP / MQTT Telemetry Ingest Endpoint
              </div>
              <p style={{ margin: '0 0 6px 0', fontSize: 12, color: '#9bb8d7' }}>
                Post raw sensor payloads directly to RoadGuard Gateway:
              </p>
              <code style={{ fontSize: 11, color: '#00e5ff', background: '#020710', padding: '4px 6px', borderRadius: 4 }}>
                POST /api/iot/ingest
              </code>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
