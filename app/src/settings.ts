import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

export type Settings = { name: string; serverUrl: string; familyCode: string };

export const SETTINGS_KEY = 'speed-monitor:settings';
export const DRIVER_ID_KEY = 'speed-monitor:driver-id';
export const DRIVER_TOKEN_KEY = 'speed-monitor:driver-token';
export const PARENT_TOKEN_KEY = 'speed-monitor:parent-token';
export const LAST_FIX_KEY = 'speed-monitor:last-fix';
export const LAST_UPLOAD_KEY = 'speed-monitor:last-upload';

export function normalizeServerUrl(value: string): string {
  let url = value.trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
  return url.replace(/\/+$/, '');
}

/** Hosted server address for release builds (set EXPO_PUBLIC_SERVER_URL at build time). */
export function fixedServerUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_SERVER_URL;
  return fromEnv ? normalizeServerUrl(fromEnv) : '';
}

export function hasFixedServerUrl(): boolean {
  return Boolean(fixedServerUrl());
}

export function defaultServerUrl(): string {
  const fixed = fixedServerUrl();
  if (fixed) return fixed;
  // Local testing: Android emulators reach the computer through 10.0.2.2.
  if (Platform.OS === 'android') return 'http://10.0.2.2:3000';
  return 'http://localhost:3000';
}

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Settings>;
      return {
        name: typeof saved.name === 'string' ? saved.name : '',
        serverUrl:
          typeof saved.serverUrl === 'string' && saved.serverUrl
            ? saved.serverUrl
            : defaultServerUrl(),
        familyCode: typeof saved.familyCode === 'string' ? saved.familyCode : '',
      };
    }
  } catch {
    // Ignore unreadable saved settings and fall back to defaults.
  }
  return { name: '', serverUrl: defaultServerUrl(), familyCode: '' };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await AsyncStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({
      name: settings.name,
      serverUrl: normalizeServerUrl(settings.serverUrl),
      familyCode: settings.familyCode.trim().toUpperCase(),
    }),
  );
}

export async function getOrCreateDriverId(): Promise<string> {
  try {
    const existing = await AsyncStorage.getItem(DRIVER_ID_KEY);
    if (existing) return existing;
  } catch {
    // Fall through and create a new id.
  }
  const id = 'driver-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  try {
    await AsyncStorage.setItem(DRIVER_ID_KEY, id);
  } catch {
    // Not saved, but the trip can still use this id.
  }
  return id;
}
