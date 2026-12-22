import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import { sendLocation } from './api';
import { coachOnReading } from './coach';
import { buildPayload, speedKmhFrom } from './payload';
import { DRIVER_TOKEN_KEY, LAST_UPLOAD_KEY, loadSettings, normalizeServerUrl } from './settings';

export const BACKGROUND_LOCATION_TASK = 'speed-monitor-background-location';

// This file must be imported at startup (see index.ts) so the task is defined
// before the app is launched in the background with no screens mounted.
if (Platform.OS !== 'web') {
  TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
    if (error) {
      console.warn('[speed-monitor] Background location error:', error.message);
      return;
    }

    const locations = (data as { locations?: Location.LocationObject[] } | undefined)?.locations;
    const latest = locations?.[locations.length - 1];
    if (!latest) return;

    try {
      const settings = await loadSettings();
      const serverUrl = normalizeServerUrl(settings.serverUrl);
      if (!serverUrl) return;

      const driverToken = await AsyncStorage.getItem(DRIVER_TOKEN_KEY);
      if (!driverToken) return;

      const speedKmh = await speedKmhFrom(latest);
      const payload = await buildPayload(settings, latest, speedKmh);
      const result = await sendLocation(serverUrl, payload, driverToken);
      // Alerts and the Speed Coach start above the limit plus the parent's allowance.
      const alertLimitKmh = result.alertLimitKmh ?? result.speedLimitKmh;

      // The Speed Coach speaks to the kid when the phone stays over the allowed speed.
      let coach = { line: '', at: 0 };
      try {
        coach = await coachOnReading(speedKmh, alertLimitKmh);
      } catch {
        // The coach must never stop the location upload.
      }

      // The screen polls this value so it can show "last update", the speed limit and the coach line.
      await AsyncStorage.setItem(
        LAST_UPLOAD_KEY,
        JSON.stringify({
          ts: Date.now(),
          speedKmh,
          speedLimitKmh: result.speedLimitKmh,
          alertLimitKmh,
          toleranceMph: result.toleranceMph ?? 0,
          overLimit: result.overLimit,
          coachLine: coach.line,
          coachAt: coach.at,
        }),
      );
    } catch (err) {
      console.warn('[speed-monitor] Background upload failed:', err);
    }
  });
}
