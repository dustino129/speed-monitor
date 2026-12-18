import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LocationObject } from 'expo-location';
import type { LocationPayload } from './api';
import { getOrCreateDriverId, LAST_FIX_KEY, type Settings } from './settings';

type LastFix = { lat: number; lng: number; ts: number };

function metersBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const earthRadius = 6371000;
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.sqrt(a));
}

/**
 * Returns the speed in km/h. Uses the GPS speed when the phone provides it.
 * Otherwise it estimates the speed from the distance since the last fix.
 */
export async function speedKmhFrom(location: LocationObject): Promise<number> {
  const { coords } = location;
  const ts = location.timestamp || Date.now();

  let previous: LastFix | null = null;
  try {
    const raw = await AsyncStorage.getItem(LAST_FIX_KEY);
    if (raw) previous = JSON.parse(raw) as LastFix;
  } catch {
    previous = null;
  }
  try {
    await AsyncStorage.setItem(
      LAST_FIX_KEY,
      JSON.stringify({ lat: coords.latitude, lng: coords.longitude, ts }),
    );
  } catch {
    // Not critical: the next fix can still use the GPS speed.
  }

  if (typeof coords.speed === 'number' && Number.isFinite(coords.speed) && coords.speed >= 0) {
    return coords.speed * 3.6;
  }

  if (previous && ts > previous.ts) {
    const seconds = (ts - previous.ts) / 1000;
    if (seconds > 0 && seconds <= 30) {
      const meters = metersBetween(previous.lat, previous.lng, coords.latitude, coords.longitude);
      return (meters / seconds) * 3.6;
    }
  }

  return 0;
}

export async function buildPayload(
  settings: Settings,
  location: LocationObject,
  speedKmh: number,
): Promise<LocationPayload> {
  const driverId = await getOrCreateDriverId();
  const heading = location.coords.heading;
  return {
    driverId,
    name: settings.name.trim() || 'Driver',
    lat: location.coords.latitude,
    lng: location.coords.longitude,
    speedKmh: Math.round(speedKmh * 10) / 10,
    heading: typeof heading === 'number' && Number.isFinite(heading) ? heading : null,
    accuracy: location.coords.accuracy ?? null,
  };
}
