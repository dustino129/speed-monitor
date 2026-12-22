import AsyncStorage from '@react-native-async-storage/async-storage';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import {
  AccountError,
  changePassword,
  createWebCode,
  deleteAccount,
  fetchMe,
  getCaptchaConfig,
  logIn,
  logOut,
  signUp,
  type AccountInfo,
  type CaptchaConfig,
} from './account';
import {
  PARENT_TOKEN_KEY,
  fixedServerUrl,
  loadSettings,
  normalizeServerUrl,
  saveSettings,
  type Settings,
} from './settings';
import {
  getMonthlyOffer,
  isBillingConfigured,
  isPurchaseCancelled,
  prepareBilling,
  purchaseMonthly,
  restorePurchases,
  type MonthlyOffer,
} from './subscription';
import { disableSpeedAlerts, enableSpeedAlerts } from './notifications';

type Props = { onSwitchRole: () => void };
type Stage = 'loading' | 'offline' | 'login' | 'paywall' | 'dashboard' | 'account';
type AuthMode = 'login' | 'signup';

const STORE_NAME = Platform.OS === 'ios' ? 'App Store' : 'Google Play';

/**
 * Parent flow on the phone:
 * 1. Log in or create an account on the hosted server.
 * 2. Start the 7-day free trial, then $4.99/month (App Store / Google Play via RevenueCat).
 * 3. See the live map of the family's drivers inside a WebView.
 */
export default function ParentView({ onSwitchRole }: Props) {
  const fixedServer = fixedServerUrl();

  const [stage, setStage] = useState<Stage>('loading');
  const [serverInput, setServerInput] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [token, setToken] = useState('');
  const [me, setMe] = useState<AccountInfo | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const settingsRef = useRef<Settings>({ name: '', serverUrl: '', familyCode: '' });

  // Login form
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [captchaConfig, setCaptchaConfig] = useState<CaptchaConfig | null>(null);
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaKey, setCaptchaKey] = useState(0);

  // Paywall
  const [offer, setOffer] = useState<MonthlyOffer | null>(null);
  const [offerAttempt, setOfferAttempt] = useState(0);
  const [offerLoading, setOfferLoading] = useState(false);
  const [offerError, setOfferError] = useState<string | null>(null);
  const [purchaseBusy, setPurchaseBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [purchaseMessage, setPurchaseMessage] = useState<string | null>(null);

  // Account screen
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Change password
  const [pwCurrent, setPwCurrent] = useState('');
  const [pwNew, setPwNew] = useState('');
  const [pwConfirm, setPwConfirm] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwMessage, setPwMessage] = useState<string | null>(null);

  // Live map
  const [dashboardUrl, setDashboardUrl] = useState('');
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardFailed, setDashboardFailed] = useState(false);
  const [dashboardReloadKey, setDashboardReloadKey] = useState(0);
  const [alertsEnabled, setAlertsEnabled] = useState(false);

  const authServerUrl = normalizeServerUrl(fixedServer || serverInput);

  // Check if this server wants a CAPTCHA for signup.
  useEffect(() => {
    if (stage !== 'login') return;
    let cancelled = false;
    setCaptchaToken('');
    if (!authServerUrl) {
      setCaptchaConfig(null);
      return;
    }
    getCaptchaConfig(authServerUrl)
      .then((config) => {
        if (!cancelled) setCaptchaConfig(config);
      })
      .catch(() => {
        if (!cancelled) setCaptchaConfig(null);
      });
    return () => {
      cancelled = true;
    };
  }, [stage, authServerUrl]);

  const clearSession = useCallback(async () => {
    // Remove this phone from speed alerts before the login is gone.
    if (serverUrl && token) await disableSpeedAlerts(serverUrl, token);
    await AsyncStorage.removeItem(PARENT_TOKEN_KEY).catch(() => {});
    setToken('');
    setMe(null);
    setDashboardUrl('');
    setOffer(null);
    setOfferError(null);
    setPurchaseMessage(null);
    setPassword('');
    setNotice(null);
    setCaptchaToken('');
    setCaptchaKey((value) => value + 1);
    setConfirmDelete(false);
    setDeleteError(null);
    setDeleteBusy(false);
    setPwCurrent('');
    setPwNew('');
    setPwConfirm('');
    setPwBusy(false);
    setPwError(null);
    setPwMessage(null);
    setDashboardLoading(false);
    setDashboardFailed(false);
    setAlertsEnabled(false);
    setStage('login');
  }, [serverUrl, token]);

  // On open: restore the saved parent login and check the subscription.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const settings = await loadSettings();
      if (cancelled) return;
      settingsRef.current = settings;
      setServerInput(settings.serverUrl);
      const storedToken = await AsyncStorage.getItem(PARENT_TOKEN_KEY).catch(() => null);
      setServerUrl(settings.serverUrl);
      if (!storedToken) {
        setStage('login');
        return;
      }
      try {
        const info = await fetchMe(settings.serverUrl, storedToken);
        if (cancelled) return;
        setToken(storedToken);
        setMe(info);
        setStage(info.subscription.active ? 'dashboard' : 'paywall');
      } catch (err) {
        if (cancelled) return;
        if (err instanceof AccountError && err.status === 401) {
          await AsyncStorage.removeItem(PARENT_TOKEN_KEY).catch(() => {});
          setStage('login');
        } else {
          setStage('offline');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);

  const retryLoad = useCallback(() => {
    setStage('loading');
    setLoadAttempt((value) => value + 1);
  }, []);

  // Ask for notification permission and save this phone for speed alerts.
  useEffect(() => {
    if (!serverUrl || !token || !me?.subscription.active) return;
    let cancelled = false;
    enableSpeedAlerts(serverUrl, token).then((ok) => {
      if (!cancelled) setAlertsEnabled(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [serverUrl, token, me?.subscription.active, me?.user.id]);

  // Ask the server for a one-time code so the map WebView can log in.
  const prepareDashboard = useCallback(async () => {
    if (!serverUrl || !token) return;
    setDashboardLoading(true);
    setDashboardFailed(false);
    try {
      const { code } = await createWebCode(serverUrl, token);
      setDashboardUrl(`${serverUrl}/auth?code=${encodeURIComponent(code)}`);
      setDashboardReloadKey((value) => value + 1);
    } catch (err) {
      if (err instanceof AccountError && err.status === 401) {
        await clearSession();
        return;
      }
      setDashboardLoading(false);
      setDashboardFailed(true);
    }
  }, [clearSession, serverUrl, token]);

  useEffect(() => {
    if (stage === 'dashboard' && !dashboardUrl && token) {
      prepareDashboard();
    }
  }, [stage, dashboardUrl, token, prepareDashboard]);

  const reloadDashboard = useCallback(async () => {
    if (!serverUrl || !token) return;
    setDashboardFailed(false);
    setDashboardLoading(true);
    try {
      const info = await fetchMe(serverUrl, token);
      setMe(info);
      if (!info.subscription.active) {
        setOffer(null);
        setOfferError(null);
        setDashboardUrl('');
        setDashboardLoading(false);
        setStage('paywall');
        return;
      }
      await prepareDashboard();
    } catch (err) {
      if (err instanceof AccountError && err.status === 401) {
        await clearSession();
        return;
      }
      setDashboardLoading(false);
      setDashboardFailed(true);
    }
  }, [clearSession, prepareDashboard, serverUrl, token]);

  const handleLogout = useCallback(async () => {
    const oldToken = token;
    await clearSession();
    if (oldToken && serverUrl) {
      logOut(serverUrl, oldToken).catch(() => {});
    }
  }, [clearSession, serverUrl, token]);

  const handleSwitchRole = useCallback(async () => {
    if (stage === 'login') {
      onSwitchRole();
      return;
    }
    await handleLogout();
    onSwitchRole();
  }, [handleLogout, onSwitchRole, stage]);

  const openAccount = useCallback(() => {
    setConfirmDelete(false);
    setDeleteError(null);
    setPwCurrent('');
    setPwNew('');
    setPwConfirm('');
    setPwError(null);
    setPwMessage(null);
    setStage('account');
  }, []);

  const closeAccount = useCallback(() => {
    setConfirmDelete(false);
    setDeleteError(null);
    setPwCurrent('');
    setPwNew('');
    setPwConfirm('');
    setPwError(null);
    setPwMessage(null);
    if (me?.subscription.active) setDashboardUrl('');
    setStage(me?.subscription.active ? 'dashboard' : 'paywall');
  }, [me]);

  const openLegal = useCallback(
    (path: string) => {
      const base = normalizeServerUrl(fixedServer || serverInput) || serverUrl;
      if (!base) return;
      Linking.openURL(base + path).catch(() => {});
    },
    [fixedServer, serverInput, serverUrl],
  );

  const confirmDeleteAccount = useCallback(async () => {
    if (deleteBusy || !token) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await deleteAccount(serverUrl, token);
      await clearSession();
      setNotice('Your account and family data were deleted.');
    } catch (err) {
      if (err instanceof AccountError && err.status === 401) {
        await clearSession();
        setNotice('Your account was deleted.');
      } else {
        setDeleteError(
          err instanceof Error ? err.message : 'Could not delete the account. Try again.',
        );
      }
    } finally {
      setDeleteBusy(false);
    }
  }, [clearSession, deleteBusy, serverUrl, token]);

  const submitPasswordChange = useCallback(async () => {
    if (pwBusy) return;
    setPwError(null);
    setPwMessage(null);
    if (!pwCurrent || !pwNew) {
      setPwError('Enter your current password and a new password.');
      return;
    }
    if (pwNew.length < 8) {
      setPwError('Use a new password with at least 8 characters.');
      return;
    }
    if (pwNew !== pwConfirm) {
      setPwError('The new passwords do not match.');
      return;
    }
    setPwBusy(true);
    try {
      await changePassword(serverUrl, token, pwCurrent, pwNew);
      setPwCurrent('');
      setPwNew('');
      setPwConfirm('');
      setPwMessage('Your password is changed.');
    } catch (err) {
      if (err instanceof AccountError && err.status === 401) {
        await clearSession();
        return;
      }
      setPwError(err instanceof Error ? err.message : 'Could not change the password. Try again.');
    } finally {
      setPwBusy(false);
    }
  }, [clearSession, pwBusy, pwConfirm, pwCurrent, pwNew, serverUrl, token]);

  const submitAuth = useCallback(async () => {
    if (authBusy) return;
    const url = normalizeServerUrl(fixedServer || serverInput);
    if (!url) {
      setAuthError('Enter the server address.');
      return;
    }
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      setAuthError('Enter your email and password.');
      return;
    }
    if (mode === 'signup' && password.length < 8) {
      setAuthError('Use a password with at least 8 characters.');
      return;
    }
    if (mode === 'signup' && captchaConfig?.required) {
      if (!captchaConfig.siteKey) {
        setAuthError('Sign up is not ready yet. Try again later.');
        return;
      }
      if (!captchaToken) {
        setAuthError('Complete the human check, then try again.');
        return;
      }
    }
    setAuthError(null);
    setNotice(null);
    setAuthBusy(true);
    try {
      const result =
        mode === 'signup'
          ? await signUp(url, cleanEmail, password, captchaToken)
          : await logIn(url, cleanEmail, password);
      await AsyncStorage.setItem(PARENT_TOKEN_KEY, result.token).catch(() => {});
      const nextSettings: Settings = { ...settingsRef.current, serverUrl: url };
      settingsRef.current = nextSettings;
      await saveSettings(nextSettings).catch(() => {});
      setServerUrl(url);
      setServerInput(url);
      setToken(result.token);
      const info: AccountInfo = {
        user: result.user,
        family: result.family,
        subscription: result.subscription,
      };
      setMe(info);
      setPassword('');
      setCaptchaToken('');
      setCaptchaKey((value) => value + 1);
      setOffer(null);
      setOfferError(null);
      setPurchaseMessage(null);
      setDashboardUrl('');
      setStage(info.subscription.active ? 'dashboard' : 'paywall');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
      if (mode === 'signup') {
        setCaptchaToken('');
        setCaptchaKey((value) => value + 1);
      }
    } finally {
      setAuthBusy(false);
    }
  }, [authBusy, captchaConfig, captchaToken, email, fixedServer, mode, password, serverInput]);

  // Load the store's monthly offer when the paywall opens.
  const userId = me?.user.id ?? '';
  useEffect(() => {
    if (stage !== 'paywall' || !userId) return;
    let cancelled = false;
    setOffer(null);
    setOfferError(null);
    setPurchaseMessage(null);
    setOfferLoading(true);
    (async () => {
      try {
        if (!isBillingConfigured()) throw new Error('BILLING_NOT_CONFIGURED');
        await prepareBilling(userId);
        const result = await getMonthlyOffer();
        if (cancelled) return;
        if (!result) {
          setOfferError('Subscriptions are not available right now. Please try again later.');
        } else {
          setOffer(result);
        }
      } catch (err) {
        if (cancelled) return;
        const code = err instanceof Error ? err.message : '';
        setOfferError(
          code === 'BILLING_NOT_CONFIGURED'
            ? 'Subscriptions are not open yet. Please try again later.'
            : 'Could not load the subscription. Check your internet connection and try again.',
        );
      } finally {
        if (!cancelled) setOfferLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [stage, userId, offerAttempt]);

  // The server is the source of truth: wait for the store webhook to activate the plan.
  const confirmSubscription = useCallback(async () => {
    setConfirming(true);
    setPurchaseMessage(null);
    try {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          const info = await fetchMe(serverUrl, token);
          if (info.subscription.active) {
            setMe(info);
            setDashboardUrl('');
            setStage('dashboard');
            return;
          }
        } catch (err) {
          if (err instanceof AccountError && err.status === 401) {
            await clearSession();
            return;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      setPurchaseMessage(
        'Your payment went through. It can take a minute to activate. Tap "Check again" in a moment.',
      );
    } finally {
      setConfirming(false);
    }
  }, [clearSession, serverUrl, token]);

  const subscribe = useCallback(async () => {
    if (!offer || purchaseBusy || confirming) return;
    setPurchaseBusy(true);
    setPurchaseMessage(null);
    try {
      await purchaseMonthly(offer.package);
      await confirmSubscription();
    } catch (err) {
      if (!isPurchaseCancelled(err)) {
        setPurchaseMessage('The purchase did not complete. Please try again.');
      }
    } finally {
      setPurchaseBusy(false);
    }
  }, [confirmSubscription, confirming, offer, purchaseBusy]);

  const restore = useCallback(async () => {
    if (purchaseBusy || confirming || !userId) return;
    setPurchaseBusy(true);
    setPurchaseMessage(null);
    try {
      if (!isBillingConfigured()) throw new Error('BILLING_NOT_CONFIGURED');
      await prepareBilling(userId);
      await restorePurchases();
      setPurchaseBusy(false);
      await confirmSubscription();
    } catch {
      setPurchaseBusy(false);
      setPurchaseMessage('Could not restore purchases. Check your internet connection and try again.');
    }
  }, [confirmSubscription, confirming, purchaseBusy, userId]);

  const subtitle =
    stage === 'dashboard'
      ? serverUrl.replace(/^https?:\/\//, '')
      : stage === 'paywall'
        ? 'Subscribe to watch live'
        : stage === 'account'
          ? 'Account and privacy'
          : stage === 'login'
            ? 'Log in to see your family'
            : '';

  const busy = purchaseBusy || confirming;

  const legalLinks = (
    <View style={styles.legalLinks}>
      <Pressable onPress={() => openLegal('/privacy')} hitSlop={8}>
        <Text style={styles.legalLinkText}>Privacy Policy</Text>
      </Pressable>
      <Text style={styles.legalDot}>\u00b7</Text>
      <Pressable onPress={() => openLegal('/terms')} hitSlop={8}>
        <Text style={styles.legalLinkText}>Terms of Use</Text>
      </Pressable>
    </View>
  );

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <StatusBar style="light" />

        {stage === 'loading' ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color="#38bdf8" />
            <Text style={styles.loadingText}>Loading...</Text>
          </View>
        ) : (
          <>
            <View style={styles.header}>
              <View style={styles.headerText}>
                <Text style={styles.title}>Parent view</Text>
                <Text style={styles.subtitle} numberOfLines={1}>
                  {subtitle}
                </Text>
              </View>
              {stage === 'dashboard' ? (
                <Pressable
                  onPress={reloadDashboard}
                  style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
                >
                  <Text style={styles.headerButtonText}>Reload</Text>
                </Pressable>
              ) : null}
              {stage === 'dashboard' || stage === 'paywall' ? (
                <Pressable
                  onPress={openAccount}
                  style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
                >
                  <Text style={styles.headerButtonText}>Account</Text>
                </Pressable>
              ) : null}
              {stage === 'account' ? (
                <>
                  <Pressable
                    onPress={closeAccount}
                    style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
                  >
                    <Text style={styles.headerButtonText}>Back</Text>
                  </Pressable>
                  <Pressable
                    onPress={handleLogout}
                    style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
                  >
                    <Text style={styles.headerButtonText}>Log out</Text>
                  </Pressable>
                </>
              ) : null}
              {stage === 'offline' ? (
                <Pressable
                  onPress={handleLogout}
                  style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
                >
                  <Text style={styles.headerButtonText}>Log out</Text>
                </Pressable>
              ) : null}
            </View>

            {stage === 'offline' ? (
              <View style={styles.centerBox}>
                <Text style={styles.errorTitle}>Can't reach the server</Text>
                <Text style={styles.errorText}>
                  Check your internet connection, then try again.
                </Text>
                <Pressable
                  onPress={retryLoad}
                  style={({ pressed }) => [styles.primaryButton, styles.stretch, pressed && styles.pressed]}
                >
                  <Text style={styles.primaryButtonText}>Try again</Text>
                </Pressable>
                <Pressable
                  onPress={handleSwitchRole}
                  style={({ pressed }) => [styles.secondaryButton, styles.stretch, pressed && styles.pressed]}
                >
                  <Text style={styles.secondaryButtonText}>Switch role</Text>
                </Pressable>
              </View>
            ) : null}

            {stage === 'login' ? (
              <ScrollView
                contentContainerStyle={styles.formContent}
                keyboardShouldPersistTaps="handled"
              >
                <Text style={styles.formTitle}>
                  {mode === 'signup' ? 'Create an account' : 'Log in'}
                </Text>
                <Text style={styles.formSub}>
                  {mode === 'signup'
                    ? 'Create a parent account for your family. The plan is $4.99 a month after a 7-day free trial.'
                    : 'Use the parent account for this family.'}
                </Text>

                <View style={styles.card}>
                  <Text style={styles.label}>Email</Text>
                  <TextInput
                    style={styles.input}
                    value={email}
                    onChangeText={(text) => {
                      setEmail(text);
                      setAuthError(null);
                    }}
                    placeholder="you@example.com"
                    placeholderTextColor="#64748b"
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    autoComplete="email"
                  />

                  <Text style={[styles.label, styles.labelSpaced]}>Password</Text>
                  <TextInput
                    style={styles.input}
                    value={password}
                    onChangeText={(text) => {
                      setPassword(text);
                      setAuthError(null);
                    }}
                    placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
                    placeholderTextColor="#64748b"
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="go"
                    onSubmitEditing={submitAuth}
                  />

                  {mode === 'signup' && captchaConfig?.required ? (
                    captchaConfig.siteKey ? (
                      <View style={styles.captchaBox}>
                        <WebView
                          key={captchaKey}
                          source={{ uri: `${authServerUrl}/captcha` }}
                          style={styles.captchaWeb}
                          originWhitelist={['*']}
                          javaScriptEnabled
                          scrollEnabled={false}
                          onMessage={(event) => {
                            try {
                              const message = JSON.parse(event.nativeEvent.data) as {
                                type?: string;
                                token?: string;
                              };
                              if (message.type === 'token' && typeof message.token === 'string') {
                                setCaptchaToken(message.token);
                              } else if (message.type === 'expired' || message.type === 'error') {
                                setCaptchaToken('');
                              }
                            } catch {
                              setCaptchaToken('');
                            }
                          }}
                        />
                      </View>
                    ) : (
                      <Text style={styles.smallText}>
                        Sign up is not ready yet. Try again later.
                      </Text>
                    )
                  ) : null}

                  {!fixedServer ? (
                    <>
                      <Text style={[styles.label, styles.labelSpaced]}>Server address</Text>
                      <TextInput
                        style={styles.input}
                        value={serverInput}
                        onChangeText={(text) => {
                          setServerInput(text);
                          setAuthError(null);
                        }}
                        placeholder="http://192.168.1.20:3000"
                        placeholderTextColor="#64748b"
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="url"
                      />
                      <Text style={styles.smallText}>
                        For local testing only. Release builds use the hosted server.
                      </Text>
                    </>
                  ) : null}
                </View>

                {notice ? (
                  <View style={styles.infoNote}>
                    <Text style={styles.infoNoteText}>{notice}</Text>
                  </View>
                ) : null}

                {authError ? (
                  <View style={styles.errorNote}>
                    <Text style={styles.errorNoteText}>{authError}</Text>
                  </View>
                ) : null}

                <Pressable
                  onPress={submitAuth}
                  disabled={authBusy}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    (authBusy || pressed) && styles.pressed,
                  ]}
                >
                  {authBusy ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <Text style={styles.primaryButtonText}>
                      {mode === 'signup' ? 'Create account' : 'Log in'}
                    </Text>
                  )}
                </Pressable>

                <Pressable
                  onPress={() => {
                    setMode(mode === 'login' ? 'signup' : 'login');
                    setAuthError(null);
                    setCaptchaToken('');
                    setCaptchaKey((value) => value + 1);
                  }}
                  style={styles.linkButton}
                >
                  <Text style={styles.linkButtonText}>
                    {mode === 'login'
                      ? 'New here? Create an account'
                      : 'Already have an account? Log in'}
                  </Text>
                </Pressable>

                {mode === 'login' ? (
                  <Pressable onPress={() => openLegal('/forgot')} style={styles.linkButton}>
                    <Text style={styles.linkButtonText}>Forgot password?</Text>
                  </Pressable>
                ) : null}

                <Pressable
                  onPress={onSwitchRole}
                  style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
                >
                  <Text style={styles.secondaryButtonText}>Switch role</Text>
                </Pressable>

                {legalLinks}
              </ScrollView>
            ) : null}

            {stage === 'paywall' ? (
              <ScrollView contentContainerStyle={styles.paywallContent}>
                <Text style={styles.eyebrow}>HELIWATCH FOR PARENTS</Text>
                <Text style={styles.paywallTitle}>Watch your kid's trip live</Text>

                <View style={styles.priceRow}>
                  <Text style={styles.price}>{offer ? offer.priceString : '$4.99'}</Text>
                  <Text style={styles.priceUnit}>/ month</Text>
                </View>
                {offer && offer.freeTrialDays > 0 ? (
                  <View style={styles.trialBadge}>
                    <Text style={styles.trialBadgeText}>{offer.freeTrialDays} days free</Text>
                  </View>
                ) : null}
                <Text style={styles.paywallNote}>
                  {offer && offer.freeTrialDays > 0
                    ? `Your first ${offer.freeTrialDays} days are free. After that, your ${STORE_NAME} account is charged ${offer.priceString} each month. Renews each month until you cancel. Cancel at least 24 hours before the ${offer.freeTrialDays} days end to pay nothing.`
                    : `Payment is charged to your ${STORE_NAME} account when you confirm. Renews each month until you cancel. Cancel anytime in your ${STORE_NAME} settings.`}
                </Text>

                <View style={styles.featureCard}>
                  <Text style={styles.feature}>Live map of where your kid is</Text>
                  <Text style={styles.feature}>Alerts when your kid goes too far over the speed limit</Text>
                  <Text style={styles.feature}>Set the speed limit and how many mph over is OK</Text>
                </View>

                {offerLoading ? (
                  <View style={styles.inlineBusy}>
                    <ActivityIndicator color="#38bdf8" />
                    <Text style={styles.smallText}>Loading the subscription...</Text>
                  </View>
                ) : null}

                {offer && !offerLoading ? (
                  <Pressable
                    onPress={subscribe}
                    disabled={busy}
                    style={({ pressed }) => [styles.primaryButton, (busy || pressed) && styles.pressed]}
                  >
                    {busy ? (
                      <ActivityIndicator color="#ffffff" />
                    ) : (
                      <Text style={styles.primaryButtonText}>
                        {offer.freeTrialDays > 0
                          ? `Start ${offer.freeTrialDays}-day free trial`
                          : `Subscribe for ${offer.priceString} a month`}
                      </Text>
                    )}
                  </Pressable>
                ) : null}

                {confirming ? (
                  <Text style={styles.centerSmallText}>Confirming your subscription...</Text>
                ) : null}

                {offerError ? (
                  <View style={styles.errorNote}>
                    <Text style={styles.errorNoteText}>{offerError}</Text>
                    {!offerLoading ? (
                      <Pressable
                        onPress={() => setOfferAttempt((value) => value + 1)}
                        style={styles.retryLink}
                      >
                        <Text style={styles.linkButtonText}>Try again</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}

                {purchaseMessage ? (
                  <View style={styles.infoNote}>
                    <Text style={styles.infoNoteText}>{purchaseMessage}</Text>
                  </View>
                ) : null}

                <Pressable
                  onPress={restore}
                  disabled={busy}
                  style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
                >
                  <Text style={styles.secondaryButtonText}>Restore purchases</Text>
                </Pressable>

                <Pressable
                  onPress={confirmSubscription}
                  disabled={busy}
                  style={styles.linkButton}
                >
                  <Text style={styles.linkButtonText}>Already subscribed? Check again</Text>
                </Pressable>

                <Pressable
                  onPress={handleSwitchRole}
                  disabled={busy}
                  style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
                >
                  <Text style={styles.secondaryButtonText}>Switch role</Text>
                </Pressable>

                {legalLinks}
              </ScrollView>
            ) : null}

            {stage === 'account' ? (
              <ScrollView contentContainerStyle={styles.paywallContent}>
                <Text style={styles.eyebrow}>ACCOUNT</Text>
                <Text style={styles.formTitle}>Your account</Text>

                <View style={styles.card}>
                  <Text style={styles.label}>Email</Text>
                  <Text style={styles.accountValue}>{me?.user.email ?? ''}</Text>

                  <Text style={[styles.label, styles.labelSpaced]}>Family code</Text>
                  <Text style={styles.accountValue}>{me?.family.inviteCode ?? ''}</Text>
                  <Text style={styles.smallText}>Share this code with your kid's phone.</Text>

                  <Text style={[styles.label, styles.labelSpaced]}>Subscription</Text>
                  <Text style={styles.accountValue}>
                    {me?.subscription.active ? 'Active \u2014 $4.99 a month' : 'Not active'}
                  </Text>
                  <Text style={styles.smallText}>
                    Manage or cancel your plan in your {STORE_NAME} subscription settings.
                  </Text>

                  <Text style={[styles.label, styles.labelSpaced]}>Speed alerts</Text>
                  <Text style={styles.accountValue}>{alertsEnabled ? 'On' : 'Off'}</Text>
                  <Text style={styles.smallText}>
                    {alertsEnabled
                      ? 'This phone gets a notification when your kid goes too far over the speed limit.'
                      : 'Turn on notifications for HeliWatch in your phone settings to get speed alerts.'}
                  </Text>
                </View>

                <View style={styles.card}>
                  <Text style={styles.label}>Change password</Text>
                  <Text style={styles.smallText}>
                    Use at least 8 characters. You stay logged in on this phone.
                  </Text>
                  <Text style={[styles.label, styles.labelSpaced]}>Current password</Text>
                  <TextInput
                    style={styles.input}
                    value={pwCurrent}
                    onChangeText={(text) => {
                      setPwCurrent(text);
                      setPwError(null);
                      setPwMessage(null);
                    }}
                    placeholder="Your current password"
                    placeholderTextColor="#64748b"
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <Text style={[styles.label, styles.labelSpaced]}>New password</Text>
                  <TextInput
                    style={styles.input}
                    value={pwNew}
                    onChangeText={(text) => {
                      setPwNew(text);
                      setPwError(null);
                      setPwMessage(null);
                    }}
                    placeholder="At least 8 characters"
                    placeholderTextColor="#64748b"
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <Text style={[styles.label, styles.labelSpaced]}>Repeat the new password</Text>
                  <TextInput
                    style={styles.input}
                    value={pwConfirm}
                    onChangeText={(text) => {
                      setPwConfirm(text);
                      setPwError(null);
                      setPwMessage(null);
                    }}
                    placeholder="Type the new password again"
                    placeholderTextColor="#64748b"
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="go"
                    onSubmitEditing={submitPasswordChange}
                  />
                  {pwError ? (
                    <View style={[styles.errorNote, styles.deleteNote]}>
                      <Text style={styles.errorNoteText}>{pwError}</Text>
                    </View>
                  ) : null}
                  {pwMessage ? (
                    <View style={[styles.infoNote, styles.deleteNote]}>
                      <Text style={styles.infoNoteText}>{pwMessage}</Text>
                    </View>
                  ) : null}
                  <Pressable
                    onPress={submitPasswordChange}
                    disabled={pwBusy}
                    style={({ pressed }) => [
                      styles.primaryButton,
                      styles.deleteNote,
                      (pwBusy || pressed) && styles.pressed,
                    ]}
                  >
                    {pwBusy ? (
                      <ActivityIndicator color="#ffffff" />
                    ) : (
                      <Text style={styles.primaryButtonText}>Change password</Text>
                    )}
                  </Pressable>
                </View>

                {legalLinks}

                <View style={styles.card}>
                  <Text style={styles.dangerTitle}>Delete account</Text>
                  {!confirmDelete ? (
                    <>
                      <Text style={styles.smallText}>
                        Delete your account and all saved family data. Your kid's phone stops
                        sharing right away.
                      </Text>
                      <Pressable
                        onPress={() => {
                          setConfirmDelete(true);
                          setDeleteError(null);
                        }}
                        style={({ pressed }) => [styles.dangerButton, pressed && styles.pressed]}
                      >
                        <Text style={styles.dangerButtonText}>Delete account</Text>
                      </Pressable>
                    </>
                  ) : (
                    <>
                      <Text style={styles.smallText}>
                        This cannot be undone. It deletes your account, family code and all saved
                        locations for your kids. Your {STORE_NAME} subscription is separate: cancel
                        it in your store settings so you are not charged again.
                      </Text>
                      {deleteError ? (
                        <View style={[styles.errorNote, styles.deleteNote]}>
                          <Text style={styles.errorNoteText}>{deleteError}</Text>
                        </View>
                      ) : null}
                      <Pressable
                        onPress={confirmDeleteAccount}
                        disabled={deleteBusy}
                        style={({ pressed }) => [
                          styles.dangerButton,
                          (deleteBusy || pressed) && styles.pressed,
                        ]}
                      >
                        {deleteBusy ? (
                          <ActivityIndicator color="#ffffff" />
                        ) : (
                          <Text style={styles.dangerButtonText}>Yes, delete my account</Text>
                        )}
                      </Pressable>
                      <Pressable
                        onPress={() => {
                          setConfirmDelete(false);
                          setDeleteError(null);
                        }}
                        disabled={deleteBusy}
                        style={({ pressed }) => [
                          styles.secondaryButton,
                          styles.deleteNote,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={styles.secondaryButtonText}>Keep my account</Text>
                      </Pressable>
                    </>
                  )}
                </View>
              </ScrollView>
            ) : null}

            {stage === 'dashboard' ? (
              <View style={styles.live}>
                {dashboardUrl ? (
                  <WebView
                    key={dashboardReloadKey}
                    source={{ uri: dashboardUrl }}
                    style={styles.webview}
                    originWhitelist={['*']}
                    javaScriptEnabled
                    domStorageEnabled
                    setSupportMultipleWindows={false}
                    onLoadStart={() => setDashboardLoading(true)}
                    onLoadEnd={() => setDashboardLoading(false)}
                    onError={() => {
                      setDashboardLoading(false);
                      setDashboardFailed(true);
                    }}
                    onHttpError={(event) => {
                      if (event.nativeEvent.statusCode >= 500) {
                        setDashboardLoading(false);
                        setDashboardFailed(true);
                      }
                    }}
                  />
                ) : null}
                {dashboardLoading && !dashboardFailed ? (
                  <View style={styles.overlay}>
                    <ActivityIndicator size="large" color="#38bdf8" />
                    <Text style={styles.overlayText}>Connecting to the server...</Text>
                  </View>
                ) : null}
                {dashboardFailed ? (
                  <View style={styles.overlay}>
                    <Text style={styles.errorTitle}>Can't reach the server</Text>
                    <Text style={styles.errorText}>
                      Check your internet connection, then try again.
                    </Text>
                    <Pressable
                      onPress={reloadDashboard}
                      style={({ pressed }) => [styles.primaryButton, styles.overlayButton, pressed && styles.pressed]}
                    >
                      <Text style={styles.primaryButtonText}>Try again</Text>
                    </Pressable>
                    <Pressable
                      onPress={handleLogout}
                      style={({ pressed }) => [styles.secondaryButton, styles.overlayButton, pressed && styles.pressed]}
                    >
                      <Text style={styles.secondaryButtonText}>Log out</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            ) : null}
          </>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0f172a' },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 14,
  },
  loadingText: { color: '#94a3b8', fontSize: 14, fontWeight: '600' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 20,
    paddingVertical: 14,
    backgroundColor: '#0f172a',
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  headerText: { flex: 1, gap: 2 },
  title: { color: '#f8fafc', fontSize: 22, fontWeight: '800' },
  subtitle: { color: '#94a3b8', fontSize: 13, fontWeight: '600' },
  headerButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  headerButtonText: { color: '#e2e8f0', fontSize: 13, fontWeight: '700' },
  formContent: { padding: 20, paddingBottom: 36, gap: 14 },
  formTitle: { color: '#f8fafc', fontSize: 24, fontWeight: '800' },
  formSub: { color: '#94a3b8', fontSize: 14, lineHeight: 20, marginTop: -6, marginBottom: 4 },
  card: {
    backgroundColor: '#1e293b',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#334155',
  },
  captchaBox: {
    marginTop: 14,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#1e293b',
  },
  captchaWeb: { width: '100%', height: 78, backgroundColor: '#1e293b' },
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
  centerSmallText: { color: '#94a3b8', fontSize: 13, textAlign: 'center' },
  errorNote: {
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    backgroundColor: '#3b1111',
    borderColor: '#ef4444',
  },
  errorNoteText: { color: '#fecaca', fontSize: 14, lineHeight: 20 },
  infoNote: {
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    backgroundColor: '#0c2a3d',
    borderColor: '#0284c7',
  },
  infoNoteText: { color: '#bae6fd', fontSize: 14, lineHeight: 20 },
  primaryButton: {
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0284c7',
    minHeight: 54,
  },
  primaryButtonText: { color: '#ffffff', fontSize: 17, fontWeight: '800', textAlign: 'center' },
  secondaryButton: {
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  secondaryButtonText: { color: '#cbd5e1', fontSize: 15, fontWeight: '700' },
  stretch: { alignSelf: 'stretch' },
  linkButton: { paddingVertical: 8, alignItems: 'center' },
  linkButtonText: { color: '#38bdf8', fontSize: 14, fontWeight: '700' },
  retryLink: { marginTop: 8 },
  legalLinks: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  legalLinkText: {
    color: '#38bdf8',
    fontSize: 13,
    fontWeight: '700',
    textDecorationLine: 'underline',
  },
  legalDot: { color: '#64748b', fontSize: 13 },
  accountValue: { color: '#f8fafc', fontSize: 16, fontWeight: '700' },
  dangerTitle: { color: '#fca5a5', fontSize: 16, fontWeight: '800', marginBottom: 2 },
  dangerButton: {
    marginTop: 12,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#dc2626',
  },
  dangerButtonText: { color: '#ffffff', fontSize: 15, fontWeight: '800', textAlign: 'center' },
  deleteNote: { marginTop: 12 },
  pressed: { opacity: 0.85 },
  paywallContent: { padding: 20, paddingBottom: 36, gap: 12 },
  eyebrow: {
    color: '#38bdf8',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.2,
    marginTop: 4,
  },
  paywallTitle: { color: '#f8fafc', fontSize: 28, fontWeight: '800', lineHeight: 34 },
  priceRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 4 },
  price: { color: '#f8fafc', fontSize: 44, fontWeight: '800', lineHeight: 48 },
  priceUnit: { color: '#94a3b8', fontSize: 17, fontWeight: '700', marginBottom: 8 },
  trialBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#14532d',
    borderColor: '#22c55e',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  trialBadgeText: { color: '#bbf7d0', fontSize: 13, fontWeight: '800' },
  paywallNote: { color: '#94a3b8', fontSize: 13, lineHeight: 19 },
  featureCard: {
    backgroundColor: '#1e293b',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#334155',
    gap: 12,
    marginVertical: 4,
  },
  feature: { color: '#e2e8f0', fontSize: 15, lineHeight: 21 },
  inlineBusy: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  errorTitle: {
    color: '#f8fafc',
    fontSize: 20,
    fontWeight: '800',
    textAlign: 'center',
  },
  errorText: {
    color: '#94a3b8',
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
  live: { flex: 1, backgroundColor: '#f1f5f9' },
  webview: { flex: 1, backgroundColor: '#f1f5f9' },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#0f172a',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 14,
  },
  overlayText: { color: '#94a3b8', fontSize: 14, fontWeight: '600' },
  overlayButton: { alignSelf: 'stretch' },
});
