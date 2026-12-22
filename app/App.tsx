import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { StatusBar } from 'expo-status-bar';
import * as TaskManager from 'expo-task-manager';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { endTripOnServer, joinFamily, sendLocation } from './src/api';
import { BACKGROUND_LOCATION_TASK } from './src/backgroundTask';
import { coachOnReading, resetCoach } from './src/coach';
import ParentView from './src/ParentView';
import { buildPayload, speedKmhFrom } from './src/payload';
import { kmhToMph } from './src/units';
import {
  DRIVER_TOKEN_KEY,
  fixedServerUrl,
  getOrCreateDriverId,
  LAST_UPLOAD_KEY,
  loadSettings,
  normalizeServerUrl,
  saveSettings,
  type Settings,
} from './src/settings';

const IS_WEB = Platform.OS === 'web';
const FIXED_SERVER = fixedServerUrl();
const UPLOAD_INTERVAL_MS = 3000;
const FOREGROUND_FALLBACK_MS = 9000;
const STALE_AFTER_MS = 12000;

type LastUpload = {
  ts: number;
  speedKmh: number;
  speedLimitKmh: number;
  alertLimitKmh?: number;
  toleranceMph?: number;
  overLimit: boolean;
  coachLine?: string;
  coachAt?: number;
};

function DriverScreen({ onSwitchRole }: { onSwitchRole: () => void }) {
  const [nameInput, setNameInput] = useState('');
  const [familyCodeInput, setFamilyCodeInput] = useState('');
  const [serverInput, setServerInput] = useState('');
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [speedKmh, setSpeedKmh] = useState(0);
  const [lastFixAt, setLastFixAt] = useState<number | null>(null);
  const [lastSentAt, setLastSentAt] = useState<number | null>(null);
  const [limitInfo, setLimitInfo] = useState<{
    speedLimitKmh: number;
    alertLimitKmh: number;
    toleranceMph: number;
    overLimit: boolean;
  } | null>(null);
  const [coachLine, setCoachLine] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const settingsRef = useRef<Settings>({ name: '', serverUrl: '', familyCode: '' });
  const tokenRef = useRef('');
  const trackingRef = useRef(false);
  const watchRef = useRef<Location.LocationSubscription | null>(null);
  const lastUploadRef = useRef(0);
  const appStateRef = useRef(AppState.currentState);
  const busyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    loadSettings().then((loaded) => {
      if (cancelled) return;
      settingsRef.current = loaded;
      setNameInput(loaded.name);
      setFamilyCodeInput(loaded.familyCode);
      setServerInput(loaded.serverUrl);
      setSettingsLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      appStateRef.current = next;
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!tracking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [tracking]);

  // On phones the background task uploads while the app is on screen too.
  // Poll its result so the screen can show "last update" and the speed limit.
  useEffect(() => {
    if (!tracking || IS_WEB) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const raw = await AsyncStorage.getItem(LAST_UPLOAD_KEY);
        if (!raw || cancelled) return;
        const saved = JSON.parse(raw) as LastUpload;
        if (saved.ts > lastUploadRef.current) {
          lastUploadRef.current = saved.ts;
          setLastSentAt(saved.ts);
          setLimitInfo({
            speedLimitKmh: saved.speedLimitKmh,
            alertLimitKmh: saved.alertLimitKmh ?? saved.speedLimitKmh,
            toleranceMph: saved.toleranceMph ?? 0,
            overLimit: saved.overLimit,
          });
          setCoachLine((current) => (saved.coachLine ? saved.coachLine : current));
          setHint((current) =>
            current && current.startsWith("Can't reach the server") ? null : current,
          );
        }
      } catch {
        // Ignore unreadable results.
      }
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [tracking]);

  const handleFix = useCallback(async (location: Location.LocationObject) => {
    if (!trackingRef.current) return;
    const fixTime = Date.now();
    setLastFixAt(fixTime);

    let speed = 0;
    try {
      speed = await speedKmhFrom(location);
    } catch {
      speed = 0;
    }
    if (!trackingRef.current) return;
    setSpeedKmh(speed);

    const current = settingsRef.current;
    const serverUrl = normalizeServerUrl(current.serverUrl);
    if (!serverUrl) return;

    const isActive = IS_WEB || appStateRef.current === 'active';
    const interval = IS_WEB ? UPLOAD_INTERVAL_MS : FOREGROUND_FALLBACK_MS;
    if (!isActive || fixTime - lastUploadRef.current < interval) return;

    // Reserve this upload slot so two gestures do not overlap.
    lastUploadRef.current = fixTime;
    try {
      const payload = await buildPayload(current, location, speed);
      const result = await sendLocation(serverUrl, payload, tokenRef.current);
      const sentAt = Date.now();
      lastUploadRef.current = sentAt;
      setLastSentAt(sentAt);
      setLimitInfo({
        speedLimitKmh: result.speedLimitKmh,
        alertLimitKmh: result.alertLimitKmh ?? result.speedLimitKmh,
        toleranceMph: result.toleranceMph ?? 0,
        overLimit: result.overLimit,
      });
      const coach = await coachOnReading(speed, result.alertLimitKmh ?? result.speedLimitKmh).catch(() => null);
      if (coach?.line) setCoachLine(coach.line);
      setHint((value) =>
        value && value.startsWith("Can't reach the server") ? null : value,
      );
    } catch {
      setHint("Can't reach the server. Check your internet connection and try again.");
    }
  }, []);

  const stopLocationServices = useCallback(async () => {
    if (watchRef.current) {
      watchRef.current.remove();
      watchRef.current = null;
    }
    if (!IS_WEB) {
      try {
        if (await TaskManager.isTaskRegisteredAsync(BACKGROUND_LOCATION_TASK)) {
          await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
        }
      } catch {
        // Task was not running.
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      trackingRef.current = false;
      if (watchRef.current) {
        watchRef.current.remove();
        watchRef.current = null;
      }
    };
  }, []);

  const startTrip = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setHint(null);
    try {
      const name = nameInput.trim() || 'Driver';
      const familyCode = familyCodeInput.trim().toUpperCase();
      const serverUrl = normalizeServerUrl(FIXED_SERVER || serverInput);
      if (!serverUrl) {
        setError('The server address is missing. Ask the parent to check the app.');
        return;
      }
      if (!familyCode) {
        setError('Enter the family code from the parent.');
        return;
      }

      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') {
        setError('Location permission is needed to measure speed. Allow it in the phone settings.');
        return;
      }

      // Register this phone with the family. The server returns a token for uploads.
      const driverId = await getOrCreateDriverId();
      let driverToken = '';
      try {
        const joined = await joinFamily(serverUrl, { driverId, name, code: familyCode });
        driverToken = joined.token;
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Can't reach the server. Check the internet connection and try again.",
        );
        return;
      }
      tokenRef.current = driverToken;
      await AsyncStorage.setItem(DRIVER_TOKEN_KEY, driverToken).catch(() => {});

      const nextSettings: Settings = { name, serverUrl, familyCode };
      await saveSettings(nextSettings);
      settingsRef.current = nextSettings;
      setNameInput(name);
      setFamilyCodeInput(familyCode);
      if (!FIXED_SERVER) setServerInput(serverUrl);

      lastUploadRef.current = 0;
      setLastSentAt(null);
      setLastFixAt(null);
      setLimitInfo(null);
      setCoachLine('');
      setSpeedKmh(0);
      await AsyncStorage.removeItem(LAST_UPLOAD_KEY).catch(() => {});
      await resetCoach();

      if (!IS_WEB) {
        const background = await Location.requestBackgroundPermissionsAsync();
        if (background.status === 'granted') {
          await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
            accuracy: Location.Accuracy.High,
            timeInterval: UPLOAD_INTERVAL_MS,
            distanceInterval: 0,
            showsBackgroundLocationIndicator: true,
            pausesUpdatesAutomatically: false,
            activityType: Location.ActivityType.AutomotiveNavigation,
            foregroundService: {
              notificationTitle: 'HeliWatch is on',
              notificationBody: 'Your speed is shared with your parent.',
              notificationColor: '#0284c7',
            },
          });
        } else {
          setHint('Background location is off. This trip only shares while the app is open on screen.');
        }
      }

      trackingRef.current = true;
      const subscription = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, timeInterval: 2000, distanceInterval: 0 },
        handleFix,
        (reason) => setHint(`Location problem: ${reason}`),
      );
      watchRef.current = subscription;
      setNow(Date.now());
      setTracking(true);
    } catch (err) {
      trackingRef.current = false;
      setTracking(false);
      setError(err instanceof Error ? err.message : 'Could not start tracking.');
      await stopLocationServices();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [handleFix, nameInput, serverInput, stopLocationServices]);

  const stopTrip = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    trackingRef.current = false;
    try {
      await stopLocationServices();
      setTracking(false);
      setSpeedKmh(0);
      setLastFixAt(null);
      setLimitInfo(null);
      setCoachLine('');
      await resetCoach();
      const serverUrl = normalizeServerUrl(settingsRef.current.serverUrl);
      if (serverUrl) {
        try {
          const driverToken =
            tokenRef.current || (await AsyncStorage.getItem(DRIVER_TOKEN_KEY)) || '';
          if (driverToken) {
            await endTripOnServer(serverUrl, await getOrCreateDriverId(), driverToken);
          }
        } catch {
          // The parent view marks the driver offline anyway once updates stop.
        }
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [stopLocationServices]);

  const speeding = tracking && limitInfo?.overLimit === true;
  const gpsFresh = lastFixAt !== null && now - lastFixAt < STALE_AFTER_MS;
  const sentText =
    lastSentAt !== null
      ? `Last update ${Math.max(0, Math.round((now - lastSentAt) / 1000))}s ago`
      : 'No update sent yet';

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <StatusBar style="light" />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.header}>
            <View style={styles.headerRow}>
              <Text style={styles.title}>HeliWatch</Text>
              {!tracking ? (
                <Pressable
                  onPress={onSwitchRole}
                  style={({ pressed }) => [styles.headerSwitch, pressed && styles.buttonPressed]}
                >
                  <Text style={styles.headerSwitchText}>Switch</Text>
                </Pressable>
              ) : null}
            </View>
            <View style={styles.statusRow}>
              <View style={[styles.statusDot, tracking ? styles.dotOn : styles.dotOff]} />
              <Text style={styles.statusText}>
                {tracking
                  ? gpsFresh
                    ? 'Sharing live'
                    : 'Waiting for GPS...'
                  : 'Not sharing'}
              </Text>
            </View>
          </View>

          <View style={[styles.speedCard, speeding && styles.speedCardOver]}>
            <View style={styles.speedRow}>
              <Text style={[styles.speedValue, speeding && styles.speedValueOver]}>
                {kmhToMph(speedKmh)}
              </Text>
              <Text style={styles.speedUnit}>mph</Text>
            </View>
            {tracking && limitInfo ? (
              <View style={[styles.limitBadge, speeding ? styles.badgeOver : styles.badgeOk]}>
                <Text style={[styles.badgeText, speeding && styles.badgeTextOver]}>
                  {speeding
                    ? `Over ${kmhToMph(limitInfo.alertLimitKmh)} mph \u2014 slow down`
                    : limitInfo.toleranceMph > 0
                      ? `Limit ${kmhToMph(limitInfo.speedLimitKmh)} mph \u00b7 ${limitInfo.toleranceMph} over OK`
                      : `Speed limit ${kmhToMph(limitInfo.speedLimitKmh)} mph`}
                </Text>
              </View>
            ) : null}
            {tracking && coachLine ? (
              <View style={styles.coachNote}>
                <Text style={styles.coachNoteText}>{coachLine}</Text>
              </View>
            ) : null}
            {tracking ? <Text style={styles.sentText}>{sentText}</Text> : null}
          </View>

          {error ? (
            <View style={[styles.note, styles.noteError]}>
              <Text style={styles.noteTextError}>{error}</Text>
            </View>
          ) : null}

          {hint ? (
            <View style={[styles.note, styles.noteHint]}>
              <Text style={styles.noteTextHint}>{hint}</Text>
            </View>
          ) : null}

          <View style={styles.card}>
            <Text style={styles.label}>Your name</Text>
            <TextInput
              style={styles.input}
              value={nameInput}
              onChangeText={setNameInput}
              placeholder="e.g. Maya"
              placeholderTextColor="#64748b"
              editable={!tracking}
              autoCapitalize="words"
              autoCorrect={false}
              maxLength={40}
            />

            <Text style={[styles.label, styles.labelSpaced]}>Family code</Text>
            <TextInput
              style={styles.input}
              value={familyCodeInput}
              onChangeText={setFamilyCodeInput}
              placeholder="e.g. DEMOKIDS"
              placeholderTextColor="#64748b"
              editable={!tracking}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={16}
            />

            {!FIXED_SERVER ? (
              <>
                <Text style={[styles.label, styles.labelSpaced]}>Server address</Text>
                <TextInput
                  style={styles.input}
                  value={serverInput}
                  onChangeText={setServerInput}
                  placeholder="http://192.168.1.20:3000"
                  placeholderTextColor="#64748b"
                  editable={!tracking}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                />
              </>
            ) : null}

            <Text style={styles.smallText}>
              Ask the parent for the family code. It links this phone to your parent's dashboard.
              Both phones need internet.
            </Text>
          </View>

          <Pressable
            onPress={tracking ? stopTrip : startTrip}
            disabled={busy || !settingsLoaded}
            style={({ pressed }) => [
              styles.button,
              tracking ? styles.buttonStop : styles.buttonStart,
              (busy || !settingsLoaded) && styles.buttonDisabled,
              pressed && styles.buttonPressed,
            ]}
          >
            {busy ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <Text style={styles.buttonText}>{tracking ? 'Stop trip' : 'Start trip'}</Text>
            )}
          </Pressable>

          <Text style={styles.footerText}>
            Keep the app open during the trip. With background permission, sharing continues
            when the screen is off.
            {IS_WEB
              ? ' The web version only shares while this tab stays open. Use the phone app for background sharing.'
              : ''}
          </Text>
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const ROLE_KEY = 'speed-monitor:role';
type Role = 'driver' | 'parent';

function RoleChooser({ onChoose }: { onChoose: (role: Role) => void }) {
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <StatusBar style="light" />
        <ScrollView contentContainerStyle={styles.chooserContent}>
          <Text style={styles.title}>HeliWatch</Text>
          <Text style={styles.chooserSubtitle}>Choose how to use this phone.</Text>
          <Pressable
            onPress={() => onChoose('parent')}
            style={({ pressed }) => [styles.roleCard, pressed && styles.buttonPressed]}
          >
            <Text style={styles.roleTitle}>I am a parent</Text>
            <Text style={styles.roleText}>See your kid's speed and location on a live map.</Text>
          </Pressable>
          <Pressable
            onPress={() => onChoose('driver')}
            style={({ pressed }) => [styles.roleCard, pressed && styles.buttonPressed]}
          >
            <Text style={styles.roleTitle}>I am a driver</Text>
            <Text style={styles.roleText}>Share your speed and location during a trip.</Text>
          </Pressable>
          <Text style={styles.footerText}>
            A parent needs a subscription to see the live map. Both phones need internet.
          </Text>
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

export default function App() {
  const [role, setRole] = useState<Role | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(ROLE_KEY)
      .then((saved) => {
        if (cancelled) return;
        setRole(saved === 'parent' || saved === 'driver' ? saved : null);
      })
      .catch(() => {
        if (!cancelled) setRole(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const chooseRole = useCallback((next: Role) => {
    setRole(next);
    AsyncStorage.setItem(ROLE_KEY, next).catch(() => {});
  }, []);

  const clearRole = useCallback(() => {
    setRole(null);
    AsyncStorage.removeItem(ROLE_KEY).catch(() => {});
  }, []);

  if (role === undefined) {
    return (
      <SafeAreaProvider>
        <SafeAreaView
          style={[styles.root, styles.loadingRoot]}
          edges={['top', 'bottom', 'left', 'right']}
        >
          <StatusBar style="light" />
          <ActivityIndicator size="large" color="#38bdf8" />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }
  if (role === null) return <RoleChooser onChoose={chooseRole} />;
  if (role === 'parent') return <ParentView onSwitchRole={clearRole} />;
  return <DriverScreen onSwitchRole={clearRole} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0f172a' },
  loadingRoot: { alignItems: 'center', justifyContent: 'center' },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerSwitch: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  headerSwitchText: { color: '#cbd5e1', fontSize: 13, fontWeight: '700' },
  chooserContent: {
    padding: 20,
    paddingBottom: 36,
    gap: 16,
    flexGrow: 1,
    justifyContent: 'center',
  },
  chooserSubtitle: { color: '#94a3b8', fontSize: 16, marginBottom: 8 },
  roleCard: {
    backgroundColor: '#1e293b',
    borderRadius: 18,
    padding: 20,
    borderWidth: 1,
    borderColor: '#334155',
    gap: 6,
  },
  roleTitle: { color: '#f8fafc', fontSize: 22, fontWeight: '800' },
  roleText: { color: '#94a3b8', fontSize: 15, lineHeight: 21 },
  scroll: { flex: 1 },
  content: { padding: 20, paddingBottom: 36, gap: 16 },
  header: { gap: 6 },
  title: { color: '#f8fafc', fontSize: 26, fontWeight: '800' },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusDot: { width: 10, height: 10, borderRadius: 5 },
  dotOn: { backgroundColor: '#22c55e' },
  dotOff: { backgroundColor: '#64748b' },
  statusText: { color: '#94a3b8', fontSize: 14, fontWeight: '600' },
  speedCard: {
    backgroundColor: '#1e293b',
    borderRadius: 20,
    paddingVertical: 26,
    paddingHorizontal: 20,
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#334155',
  },
  speedCardOver: { borderColor: '#ef4444', backgroundColor: '#3b1111' },
  speedRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  speedValue: {
    color: '#f8fafc',
    fontSize: 92,
    fontWeight: '800',
    lineHeight: 100,
    fontVariant: ['tabular-nums'],
  },
  speedValueOver: { color: '#fca5a5' },
  speedUnit: { color: '#94a3b8', fontSize: 20, fontWeight: '700', marginBottom: 16 },
  limitBadge: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, marginTop: 6 },
  badgeOk: { backgroundColor: '#052e16' },
  badgeOver: { backgroundColor: '#7f1d1d' },
  badgeText: { color: '#86efac', fontSize: 13, fontWeight: '700' },
  badgeTextOver: { color: '#fecaca' },
  coachNote: {
    marginTop: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#f59e0b',
  },
  coachNoteText: { color: '#fde68a', fontSize: 15, fontWeight: '700', textAlign: 'center' },
  sentText: { color: '#94a3b8', fontSize: 13, marginTop: 10 },
  note: { borderRadius: 12, padding: 12, borderWidth: 1 },
  noteError: { backgroundColor: '#3b1111', borderColor: '#ef4444' },
  noteTextError: { color: '#fecaca', fontSize: 14, lineHeight: 20 },
  noteHint: { backgroundColor: '#3b2a0a', borderColor: '#d97706' },
  noteTextHint: { color: '#fde68a', fontSize: 14, lineHeight: 20 },
  card: { backgroundColor: '#1e293b', borderRadius: 16, padding: 16, borderWidth: 1, borderColor: '#334155' },
  label: { color: '#cbd5e1', fontSize: 13, fontWeight: '700', marginBottom: 6 },
  labelSpaced: { marginTop: 14 },
  input: {
    backgroundColor: '#0f172a',
    borderColor: '#475569',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#f8fafc',
    fontSize: 16,
  },
  smallText: { color: '#94a3b8', fontSize: 12, lineHeight: 17, marginTop: 8 },
  button: {
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 54,
  },
  buttonStart: { backgroundColor: '#0284c7' },
  buttonStop: { backgroundColor: '#dc2626' },
  buttonDisabled: { opacity: 0.55 },
  buttonPressed: { opacity: 0.85 },
  buttonText: { color: '#ffffff', fontSize: 18, fontWeight: '800' },
  footerText: { color: '#64748b', fontSize: 12, lineHeight: 18, textAlign: 'center' },
});
