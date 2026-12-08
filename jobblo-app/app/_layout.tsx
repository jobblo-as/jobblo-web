import './global.css';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { useColorScheme } from 'nativewind';
import { useRouter, usePathname, type ErrorBoundaryProps } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BootSplash } from '../src/components/BootSplash';
import AppProviders from '../src/providers/AppProviders';
import {
  subscribeToPushResponses,
  type PushNotificationData,
} from '../src/services/pushNotifications.service';
import { NotificationRealtime } from '../src/components/NotificationRealtime';
import { OrderRealtime } from '../src/components/OrderRealtime';
import { useAuthStore } from '../src/store/authStore';
import { loadThemePreference } from '../src/theme/themePreference';
import { apiBaseUrl } from '../src/api/client';
import { captureError, setScreen, startMonitoring } from '../src/monitoring/reporter';
import { BugReportSheet } from '../src/features/bugReport/BugReportSheet';
import { useBugReport } from '../src/features/bugReport/store';
import { useMaintenanceStatus } from '../src/hooks/useMaintenanceStatus';
import { MEMBERSHIP_ENABLED } from '../src/config/features';
import { getSafePayCheckout } from '../src/services/safepay.service';
import { resolveOrderRoute } from '../src/utils/orderRoute';

// Before the first render, so a crash while mounting is reported too.
void startMonitoring(apiBaseUrl);

/** Render crash anywhere below the root: report it and offer a retry instead of a white screen. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  // This screen replaces the layouts (and their report host): the sheet lives here.
  const [reporting, setReporting] = useState(false);
  useEffect(() => {
    captureError(error, { kind: 'render' });
  }, [error]);
  return (
    <View
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        backgroundColor: '#F8FAFC',
      }}
    >
      <Text style={{ fontSize: 18, fontWeight: '600', color: '#111827', marginBottom: 8 }}>
        Noe gikk galt
      </Text>
      <Text style={{ fontSize: 14, color: '#6B7280', textAlign: 'center', marginBottom: 20 }}>
        Feilen er rapportert. Prøv igjen, eller start appen på nytt.
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={retry}
        style={{
          backgroundColor: '#2D4A3E',
          paddingHorizontal: 20,
          paddingVertical: 12,
          borderRadius: 10,
        }}
      >
        <Text style={{ color: '#FFFFFF', fontWeight: '600' }}>Prøv igjen</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => setReporting(true)}
        style={{ marginTop: 16, padding: 8 }}
      >
        <Text style={{ color: '#2D4A3E', fontWeight: '600' }}>Rapporter feilen</Text>
      </Pressable>
      <BugReportSheet
        visible={reporting}
        onClose={() => setReporting(false)}
        pageUrl={useBugReport.getState().lastScreen}
      />
    </View>
  );
}

// Dark mode only: light keeps React Navigation's default theme exactly as before.
const JOBBLO_DARK = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: '#121411',
    card: '#1C1F1B',
    border: '#2E322C',
    text: '#F2F3EE',
    primary: '#7DBE92',
  },
};

/**
 * Vedlikeholdsmodus for the whole app: users see the message; staff and the sign-in screens are
 * not covered (the API enforces the same in backend services/maintenance.js).
 */
function MaintenanceScreen({ pathname, dark }: { pathname: string; dark: boolean }) {
  const { siteOff } = useMaintenanceStatus();
  const role = useAuthStore((state) => state.user?.role);
  const open =
    !siteOff ||
    role === 'superAdmin' ||
    role === 'developer' ||
    /^\/(login|register|forgot-password|oauth-success|welcome|terms)/.test(pathname);
  if (open) return null;
  return (
    <View
      accessibilityRole="alert"
      style={{
        position: 'absolute',
        inset: 0,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        backgroundColor: dark ? '#121411' : '#F8FAFC',
      }}
    >
      <Text
        style={{
          fontSize: 22,
          fontWeight: '700',
          color: dark ? '#F2F3EE' : '#0B0B0B',
          marginBottom: 10,
        }}
      >
        Vedlikehold
      </Text>
      <Text style={{ fontSize: 15, color: dark ? '#B8BCB3' : '#3F5A46', textAlign: 'center' }}>
        {siteOff}
      </Text>
    </View>
  );
}

export default function RootLayout() {
  const { colorScheme } = useColorScheme();
  const dark = colorScheme === 'dark';
  const router = useRouter();
  const pathname = usePathname();
  const hydrated = useAuthStore((state) => state.hydrated);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const hydratedRef = useRef(hydrated);
  const authenticatedRef = useRef(isAuthenticated);
  const pendingNotificationRef = useRef<PushNotificationData | null>(null);
  const handledNotificationRef = useRef<string | null>(null);
  hydratedRef.current = hydrated;
  authenticatedRef.current = isAuthenticated;
  const [splashDone, setSplashDone] = useState(false);
  const hideSplash = useCallback(() => setSplashDone(true), []);

  const routeNotification = useCallback(
    (data: PushNotificationData) => {
      const key = data.notificationId || JSON.stringify(data);
      if (handledNotificationRef.current === key) return;
      handledNotificationRef.current = key;
      // Held only until the stored session is known. Tapped while signed out, it belonged to the
      // previous account: replaying it after the next sign-in opened their chat for someone else.
      if (!hydratedRef.current) {
        pendingNotificationRef.current = data;
        return;
      }
      if (!authenticatedRef.current) return;

      if (data.type === 'chat_message' && data.chatId) {
        router.push({ pathname: '/(app)/messages/[chatId]', params: { chatId: data.chatId } });
      } else if (data.type === 'job_request') {
        const serviceId = data.serviceId || data.jobId;
        if (!serviceId) return;
        router.push({ pathname: '/(app)/job-applicants/[serviceId]', params: { serviceId } });
      } else if (data.type === 'job_photos') {
        // "Legg til bilder" reminder, a day after posting without photos: the job, where the
        // owner has the add-photos button.
        const serviceId = data.serviceId || data.jobId;
        if (!serviceId) return;
        router.push({ pathname: '/(app)/jobs/[id]', params: { id: serviceId } });
      } else if (
        (data.type === 'application_status' || data.type === 'order' || data.type === 'payment') &&
        data.orderId
      ) {
        // An order event (paid, ready for review, dispute, payout), or an order notice sent
        // without an event (the auto-release warning): open that order on the viewer's side.
        const orderId = data.orderId;
        const rawUserId = useAuthStore.getState().user?._id;
        const userId = typeof rawUserId === 'string' ? rawUserId : null;
        getSafePayCheckout(orderId)
          .then((res) => resolveOrderRoute(res.order, userId))
          .catch(() => null)
          .then((route) => router.push(route ?? '/(app)/my-applications'));
      } else if (data.type === 'application_status') {
        router.push('/(app)/my-applications');
      } else if (data.type === 'application' && (data.serviceId || data.jobId)) {
        // A job notice without an event (renovation contract signing, a withdrawn application):
        // the job page, which links on to the contract.
        router.push({
          pathname: '/(app)/jobs/[id]',
          params: { id: (data.serviceId || data.jobId)! },
        });
      } else if (data.type === 'support_ticket') {
        router.push('/(app)/profile/support');
      } else if (data.type === 'subscription_payment_failed') {
        // A renewal payment failed. Where plans are off (iOS) the notice is in Varsler.
        router.push(MEMBERSHIP_ENABLED ? '/(app)/profile/settings/subscription' : '/(app)/alerts');
      } else {
        // Anything else (an admin update, a chat report asking for more information, a type
        // this version does not know): the notice is in "Varsler". A tap used to do nothing.
        router.push('/(app)/alerts');
      }
    },
    [router]
  );

  useEffect(() => {
    void loadThemePreference();
  }, []);

  useEffect(() => {
    setScreen(pathname);
    // The screen a "Rapporter en feil" report is about (the last one before Innstillinger).
    useBugReport.getState().trackScreen(pathname);
  }, [pathname]);

  useEffect(() => subscribeToPushResponses(routeNotification), [routeNotification]);

  useEffect(() => {
    const pending = pendingNotificationRef.current;
    if (!pending || !hydrated) return;
    pendingNotificationRef.current = null;
    if (!isAuthenticated) return;
    const key = pending.notificationId || JSON.stringify(pending);
    handledNotificationRef.current = null;
    routeNotification({ ...pending, notificationId: key });
  }, [hydrated, isAuthenticated, routeNotification]);

  return (
    <AppProviders>
      <ThemeProvider value={dark ? JOBBLO_DARK : DefaultTheme}>
        <NotificationRealtime />
        <OrderRealtime />
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: dark ? '#121411' : '#F8FAFC' },
          }}
        />
        <MaintenanceScreen pathname={pathname} dark={dark} />
        {!splashDone ? <BootSplash ready={hydrated} onDone={hideSplash} /> : null}
      </ThemeProvider>
    </AppProviders>
  );
}
