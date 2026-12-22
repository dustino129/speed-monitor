import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import {
  Linking,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { loadSettings, normalizeServerUrl, saveSettings, type Settings } from './settings';

type Props = { onSwitchRole: () => void };

/**
 * Parent screen for the web build: the live dashboard is already a web page,
 * so open it in a new browser tab and log in with the parent account there.
 */
export default function ParentView({ onSwitchRole }: Props) {
  const [settings, setSettings] = useState<Settings>({
    name: '',
    serverUrl: '',
    familyCode: '',
  });
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadSettings().then((loaded) => {
      if (cancelled) return;
      setSettings(loaded);
      setInput(loaded.serverUrl);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const openDashboard = useCallback(() => {
    const url = normalizeServerUrl(input);
    if (!url) {
      setError('Enter the server address, for example http://192.168.1.20:3000');
      return;
    }
    setError(null);
    setInput(url);
    const next: Settings = { ...settings, serverUrl: url };
    setSettings(next);
    saveSettings(next).catch(() => {});
    Linking.openURL(url + '/').catch(() => {
      setError('Could not open the dashboard. Check the server address.');
    });
  }, [input, settings]);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <StatusBar style="light" />
        <View style={styles.content}>
          <Text style={styles.title}>Parent view</Text>
          <Text style={styles.subtitle}>
            The live map opens in a browser tab. Log in with your parent account there.
          </Text>
          <View style={styles.card}>
            <Text style={styles.label}>Server address</Text>
            <TextInput
              style={styles.input}
              value={input}
              onChangeText={(text) => {
                setInput(text);
                setError(null);
              }}
              placeholder="http://192.168.1.20:3000"
              placeholderTextColor="#64748b"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              onSubmitEditing={openDashboard}
            />
            <Text style={styles.smallText}>
              Start the 7-day free trial, then $4.99 a month, in the HeliWatch app on your
              phone. This browser version uses the same parent account.
            </Text>
          </View>
          {error ? (
            <View style={styles.errorNote}>
              <Text style={styles.errorNoteText}>{error}</Text>
            </View>
          ) : null}
          <Pressable
            onPress={openDashboard}
            style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
          >
            <Text style={styles.primaryButtonText}>Open live map</Text>
          </Pressable>
          <Pressable
            onPress={onSwitchRole}
            style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
          >
            <Text style={styles.secondaryButtonText}>Switch role</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0f172a' },
  content: { padding: 20, gap: 16, width: '100%', maxWidth: 520, alignSelf: 'center' },
  title: { color: '#f8fafc', fontSize: 26, fontWeight: '800' },
  subtitle: { color: '#94a3b8', fontSize: 14, marginTop: -8, lineHeight: 20 },
  card: {
    backgroundColor: '#1e293b',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#334155',
  },
  label: { color: '#cbd5e1', fontSize: 13, fontWeight: '700', marginBottom: 6 },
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
  errorNote: {
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    backgroundColor: '#3b1111',
    borderColor: '#ef4444',
  },
  errorNoteText: { color: '#fecaca', fontSize: 14, lineHeight: 20 },
  primaryButton: {
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    backgroundColor: '#0284c7',
  },
  primaryButtonText: { color: '#ffffff', fontSize: 17, fontWeight: '800' },
  secondaryButton: {
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  secondaryButtonText: { color: '#cbd5e1', fontSize: 15, fontWeight: '700' },
  pressed: { opacity: 0.85 },
});
