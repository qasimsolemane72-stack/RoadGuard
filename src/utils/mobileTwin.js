/**
 * Builds a temporary CORRIDORS-compatible 3D Digital Twin definition centered
 * around a real-time smartphone bump coordinate.
 */
export function buildDynamicMobileCorridor(bump) {
  const lat = Number(bump?.location?.lat ?? bump?.report?.lat);
  const lng = Number(bump?.location?.lng ?? bump?.report?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }

  const deviceId = String(bump?.deviceId || bump?.report?.sourceDeviceId || 'MOB-WEB');
  const peakG = Number(bump?.peakG ?? bump?.report?.lastAccelZPeak ?? 2.2);
  const priority = String(bump?.priority || bump?.report?.severity || (peakG >= 2.8 ? 'critical' : peakG >= 2.0 ? 'moderate' : 'minor')).toLowerCase();
  const demoCoordinates = Boolean(bump?.demoCoordinates);
  const reportId = bump?.report?.id || null;
  const locality = bump?.report?.locality || bump?.report?.city || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  const capturedAt = Number(bump?.timestamp || Date.now());

  // ~280m offset scaled for latitude so the fallback arterial & detour align cleanly in meters
  const dLat = 0.0025;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const dLng = 0.0025 / cosLat;

  const mainRoad = [
    { lat: lat - dLat, lng: lng - dLng * 0.55 },
    { lat: lat - dLat * 0.4, lng: lng - dLng * 0.22 },
    { lat, lng },
    { lat: lat + dLat * 0.4, lng: lng + dLng * 0.22 },
    { lat: lat + dLat, lng: lng + dLng * 0.55 },
  ];

  const detourRoad = [
    { lat: lat - dLat, lng: lng - dLng * 0.55 },
    { lat: lat - dLat * 0.35, lng: lng + dLng * 0.55 },
    { lat: lat + dLat * 0.4, lng: lng + dLng * 0.78 },
    { lat: lat + dLat, lng: lng + dLng * 0.55 },
  ];

  return {
    id: 'live_mobile_twin',
    name: `Live Phone Event: ${locality}`,
    code: demoCoordinates ? 'LIVE PHONE · DEMO COORDS' : 'LIVE PHONE · REAL GPS',
    center: { lat, lng },
    zoom: 16,
    mainRoad,
    detourRoad,
    defectRange: [0.38, 0.62],
    rsu: {
      lat: lat - dLat * 0.45,
      lng: lng - dLng * 0.25,
      label: `RSU-TEMP // ${deviceId}`,
    },
    hazard: {
      lat,
      lng,
      label: `MOBILE ${priority.toUpperCase()} // ${peakG.toFixed(2)}g`,
    },
    isTemporary: true,
    demoCoordinates,
    sourceDeviceId: deviceId,
    reportId,
    peakG: Number(peakG.toFixed(2)),
    priority,
    score: bump?.score ?? bump?.report?.score ?? null,
    locality,
    capturedAt,
  };
}
