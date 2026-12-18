import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { registerPushToken, unregisterPushToken } from './account';

export const SPEED_ALERTS_CHANNEL = 'speed-alerts';

if (Platform.OS !== 'web') {
  // Show the alert on screen when the app is open.
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

let registeredToken = '';

/**
 * Ask for notification permission, get this phone's push address, and send it to
 * the server. The server sends a notification when a kid goes over the limit.
 * Returns true when this phone can get speed alerts.
 */
export async function enableSpeedAlerts(serverUrl: string, authToken: string): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(SPEED_ALERTS_CHANNEL, {
        name: 'Speed limit alerts',
        description: 'Tells you when your kid goes over the speed limit.',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#ef4444',
        sound: 'default',
      });
    }

    let status = (await Notifications.getPermissionsAsync()).status;
    if (status !== 'granted') {
      status = (await Notifications.requestPermissionsAsync()).status;
    }
    if (status !== 'granted') return false;

    // Expo sets this ID on the first EAS build for the project.
    const projectId =
      Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId;
    if (!projectId) return false;

    const { data: pushToken } = await Notifications.getExpoPushTokenAsync({ projectId });
    if (!pushToken) return false;

    await registerPushToken(serverUrl, authToken, pushToken, Platform.OS);
    registeredToken = pushToken;
    return true;
  } catch {
    return false;
  }
}

/** Stop alerts on this phone, for example when the parent logs out. */
export async function disableSpeedAlerts(serverUrl: string, authToken: string): Promise<void> {
  if (Platform.OS === 'web' || !registeredToken) return;
  const token = registeredToken;
  registeredToken = '';
  try {
    await unregisterPushToken(serverUrl, authToken, token);
  } catch {
    // The server removes the token when the account is deleted.
  }
}
