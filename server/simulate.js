// Sends fake driver locations to the server so you can test without a phone.
// Usage: FAMILY_CODE=DEMOKIDS npm run simulate
// (SERVER_URL=http://localhost:3000 by default)

const SERVER_URL = (process.env.SERVER_URL || 'http://localhost:3000').replace(/\/+$/, '');
const DRIVER_ID = process.env.DRIVER_ID || 'demo-driver';
const DRIVER_NAME = process.env.DRIVER_NAME || 'Maya (demo)';
const FAMILY_CODE = process.env.FAMILY_CODE || 'DEMOKIDS';
const INTERVAL_MS = 2000;

// A loop through downtown San Francisco: [lat, lng, speed in km/h for this segment]
const ROUTE = [
  [37.7897, -122.4014, 34],
  [37.7880, -122.4075, 48],
  [37.7830, -122.4089, 58],
  [37.7793, -122.4147, 74],
  [37.7750, -122.4194, 79],
  [37.7710, -122.4150, 52],
  [37.7765, -122.4060, 41],
  [37.7835, -122.3985, 66],
];

function haversineMeters(aLat, aLng, bLat, bLng) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function bearing(aLat, aLng, bLat, bLng) {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(bLng - aLng)) * Math.cos(toRad(bLat));
  const x =
    Math.cos(toRad(aLat)) * Math.sin(toRad(bLat)) -
    Math.sin(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.cos(toRad(bLng - aLng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

let current = { lat: ROUTE[0][0], lng: ROUTE[0][1] };
let targetIndex = 1;
let busy = false;
let driverToken = '';
let joining = false;

async function joinFamily() {
  if (joining) return false;
  joining = true;
  try {
    const res = await fetch(`${SERVER_URL}/api/drivers/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ driverId: DRIVER_ID, name: DRIVER_NAME, code: FAMILY_CODE }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error(`[demo] could not join the family: ${data.error || res.status}`);
      return false;
    }
    driverToken = data.token;
    console.log(`[demo] joined family ${FAMILY_CODE} as ${DRIVER_NAME}`);
    return true;
  } catch (err) {
    console.error(`[demo] could not reach ${SERVER_URL} (${err.message}). Is the server running?`);
    return false;
  } finally {
    joining = false;
  }
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    if (!driverToken && !(await joinFamily())) return;

    const speedKmh = ROUTE[targetIndex][2];
    const target = ROUTE[targetIndex];
    let remaining = (speedKmh / 3.6) * (INTERVAL_MS / 1000);

    while (remaining > 0) {
      const dist = haversineMeters(current.lat, current.lng, target[0], target[1]);
      if (dist <= remaining) {
        current = { lat: target[0], lng: target[1] };
        remaining -= dist;
        targetIndex = (targetIndex + 1) % ROUTE.length;
        break;
      }
      const frac = remaining / dist;
      current = {
        lat: current.lat + (target[0] - current.lat) * frac,
        lng: current.lng + (target[1] - current.lng) * frac,
      };
      remaining = 0;
    }

    const nextTarget = ROUTE[targetIndex];
    const heading = bearing(current.lat, current.lng, nextTarget[0], nextTarget[1]);

    const res = await fetch(`${SERVER_URL}/api/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${driverToken}` },
      body: JSON.stringify({
        driverId: DRIVER_ID,
        name: DRIVER_NAME,
        lat: current.lat,
        lng: current.lng,
        speedKmh,
        heading,
        accuracy: 8,
      }),
    });
    if (res.status === 401) {
      // Session or family changed: join again on the next tick.
      driverToken = '';
      return;
    }
    if (!res.ok) {
      console.error(`[demo] server replied ${res.status}: ${await res.text()}`);
    } else {
      const data = await res.json();
      console.log(
        `[demo] ${String(speedKmh).padStart(3)} km/h  at ${current.lat.toFixed(5)}, ${current.lng.toFixed(5)}` +
          (data.overLimit ? '  <-- over limit' : ''),
      );
    }
  } catch (err) {
    console.error(`[demo] could not reach ${SERVER_URL} (${err.message}). Is the server running?`);
  } finally {
    busy = false;
  }
}

tick();
const timer = setInterval(tick, INTERVAL_MS);

async function stop() {
  clearInterval(timer);
  if (driverToken) {
    try {
      await fetch(`${SERVER_URL}/api/trip/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${driverToken}` },
        body: JSON.stringify({ driverId: DRIVER_ID }),
      });
    } catch {
      // Server may already be down; nothing else to do.
    }
  }
  process.exit(0);
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
