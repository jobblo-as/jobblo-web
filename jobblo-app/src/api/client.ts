import axios, { type InternalAxiosRequestConfig } from 'axios';
import { Alert } from 'react-native';
import * as Device from 'expo-device';
import { authStorage as storage } from '../utils/authStorage';
import { monitorAxios } from '../monitoring/reporter';
import { getInstallId } from '../utils/installId';

/**
 * This phone's model for the "Aktive økter" list, e.g. "iPhone 15 Pro" or "Samsung SM-S911B".
 * The backend stores it on the session (X-Device-Name); a User-Agent from React Native
 * carries no model at all. Printable ASCII only, so it is always a valid header value.
 */
const DEVICE_NAME = (() => {
  const model = Device.modelName ?? '';
  const maker = Device.manufacturer ?? '';
  const withMaker =
    maker && maker.toLowerCase() !== 'apple' && !model.toLowerCase().startsWith(maker.toLowerCase())
      ? `${maker.charAt(0).toUpperCase()}${maker.slice(1)} ${model}`
      : model;
  return withMaker
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, 60);
})();

/**
 * Opt out of this client's session handling for one request.
 *
 * Set it when the caller is presenting a bearer token that is NOT the stored session — the
 * OAuth hand-off verifying a freshly minted token against `/auth/profile` before anybody is
 * signed in. Three things change for such a request: the interceptor leaves the caller's
 * `Authorization` header alone instead of overwriting it from storage, a 401 does not try to
 * refresh (there is no session to refresh), and a 401 does not tear down the session (a
 * rejected hand-off token must not sign out whoever is already using the app).
 */
declare module 'axios' {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  export interface AxiosRequestConfig {
    _callerSuppliedAuth?: boolean;
  }
}

const rawBaseUrl = (() => {
  const configuredUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (configuredUrl) return configuredUrl.replace(/\/$/, '');
  // Local development only: app.config.js refuses to build any other EAS profile without an
  // https:// EXPO_PUBLIC_API_URL (EAS_BUILD_PROFILE is not inlined into the bundle, so that
  // check cannot live here).
  return 'http://localhost:5001/api';
})();

const baseUrl = rawBaseUrl.endsWith('/api') ? rawBaseUrl : `${rawBaseUrl}/api`;
export const apiBaseUrl = baseUrl;

const apiClient = axios.create({
  baseURL: baseUrl,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.request.use(async (config) => {
  if (DEVICE_NAME && config.headers) config.headers['X-Device-Name'] = DEVICE_NAME;
  // Pseudonymous install id for security monitoring (utils/installId); none = no header.
  const installId = await getInstallId();
  if (installId && config.headers) config.headers['X-Install-Id'] = installId;

  // With the default JSON Content-Type, axios turns a FormData body into JSON, so files
  // never arrive (the server saw no fields: 400 on avatar upload). Uploads are multipart,
  // whichever service sends them, and get time to finish on mobile data.
  if (typeof FormData !== 'undefined' && config.data instanceof FormData && config.headers) {
    config.headers['Content-Type'] = 'multipart/form-data';
    if (!config.timeout || config.timeout < 90_000) config.timeout = 90_000;
  }

  // The caller brought its own credential; overwriting it from storage would send the old
  // session's token to an endpoint that was asked to check a different one.
  if (config._callerSuppliedAuth) return config;

  try {
    const token = await storage.getItem('token');
    if (token && config.headers) {
      config.headers.Authorization = `Bearer ${token}`;
    }
  } catch (error) {
    console.warn('Unable to attach auth token:', error);
  }

  return config;
});

/**
 * Silent access-token refresh.
 *
 * The backend issues a 1-hour access token and a 7-day refresh token
 * (`backend/utils/tokenUtils.js`). The refresh token is delivered ONLY as an httpOnly
 * cookie, and `POST /api/auth/refresh-token` reads it only from `req.cookies.refreshToken`, so
 * JS can never hold it. What makes a client-side refresh possible anyway is that the
 * cookie is persistent (`maxAge` 7 days), so React Native's native cookie store keeps
 * sending it across JS reloads.
 *
 * Without this, every 401 was terminal: reloading the app more than an hour after login
 * hit `TOKEN_EXPIRED` on the first request and the user was logged straight back out.
 */
const AUTH_PATHS_WITHOUT_REFRESH = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh-token',
  '/auth/logout',
];

function isAuthEndpoint(url?: string) {
  return !!url && AUTH_PATHS_WITHOUT_REFRESH.some((path) => url.includes(path));
}

/** The account a JWT names (`id`, backend/utils/tokenUtils.js). Read, not verified: the server verifies. */
function tokenUserId(token: string | null): string | null {
  try {
    const payload = token?.split('.')[1];
    if (!payload) return null;
    const { id } = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {
      id?: unknown;
    };
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}

async function requestNewAccessToken(): Promise<string | null> {
  try {
    // Bare axios rather than `apiClient`: routing this through our own interceptors
    // would let a failing refresh recurse into itself.
    const response = await axios.post<{ accessToken?: string }>(
      // `/auth/refresh-token` is the route the backend actually registers
      // (`backend/routes/auth.js`), and the one the web client uses. Asking for
      // `/auth/refresh` returned 404, so every expired access token ended the session.
      `${baseUrl}/auth/refresh-token`,
      {},
      { withCredentials: true, timeout: 15000 }
    );

    const token = response.data?.accessToken;
    if (typeof token !== 'string' || !token) return null;

    let authStore: typeof import('../store/authStore').useAuthStore | null = null;
    try {
      // Lazy require avoids a circular import at module load time.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      authStore = (require('../store/authStore') as typeof import('../store/authStore'))
        .useAuthStore;
    } catch {
      // Storage is what the request interceptor actually reads, so a missing store
      // costs consistency, not the session.
    }

    // The refresh cookie belongs to the device's native cookie store, not to this session: after
    // a sign-out of A whose server call failed, it is still A's. Accepting its token would
    // silently switch B (signed in since, e.g. via OAuth, with no cookie of their own) into A.
    // So the new token must name the account this session is signed in as, else it is a failed
    // refresh (the caller tears down; the logout call there also revokes A's leftover cookie).
    const storeUser = authStore?.getState().user;
    const expected = [
      storeUser && typeof storeUser._id === 'string' ? storeUser._id : null,
      tokenUserId(await storage.getItem('token')),
    ].filter(Boolean);
    const refreshedId = tokenUserId(token);
    if (!expected.length || expected.some((id) => id !== refreshedId)) return null;

    await storage.setItem('token', token);
    authStore?.setState({ token, isAuthenticated: true });
    return token;
  } catch {
    return null;
  }
}

/** One refresh at a time, shared by every request that got a 401 in the same window. */
let refreshInFlight: Promise<string | null> | null = null;

function refreshAccessToken(): Promise<string | null> {
  if (!refreshInFlight) {
    refreshInFlight = requestNewAccessToken().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

let teardownInFlight: Promise<void> | null = null;

async function handleAuthFailure() {
  if (teardownInFlight) return teardownInFlight;
  teardownInFlight = (async () => {
    try {
      // Lazy require avoids circular import at module load time.
      // chatSocket.service uses the same pattern for authStore.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { useAuthStore } = require('../store/authStore') as typeof import('../store/authStore');
      await useAuthStore.getState().logout();
    } catch {
      // If the store is unavailable (should not happen), at minimum clear
      // persisted credentials so the next cold start lands on the login screen.
      await storage.removeItem('token').catch(() => undefined);
      await storage.removeItem('user').catch(() => undefined);
    }
    // Reset so a later session can be torn down too, instead of this being a
    // one-shot guard for the lifetime of the JS context.
  })().finally(() => {
    teardownInFlight = null;
  });
  return teardownInFlight;
}

type RetriableConfig = InternalAxiosRequestConfig & { _retriedAfterRefresh?: boolean };

// Vedlikeholdsmodus (backend services/maintenance.js). The 503 refreshes the status at once, so
// the full-screen overlay (site) or the area's notice shows now instead of at the next 60 s poll.
// The whole site gets no alert on top of its overlay; an area says why at most once a minute.
const maintenanceShownAt = new Map<string, number>();
function showMaintenance(data: { area?: string; message?: string }) {
  // Lazy require, like the MFA branch below: providers/queryClient must not load at import time.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { queryClient } =
    require('../providers/queryClient') as typeof import('../providers/queryClient');
  void queryClient.invalidateQueries({ queryKey: ['maintenance-status'] });
  const area = data.area ?? 'site';
  if (area === 'site') return;
  if (Date.now() - (maintenanceShownAt.get(area) ?? 0) < 60_000) return;
  maintenanceShownAt.set(area, Date.now());
  Alert.alert('Vedlikehold', data.message || 'Vi utfører vedlikehold. Prøv igjen om litt.');
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (error?.response?.status === 503 && error.response.data?.code === 'MAINTENANCE')
      showMaintenance(error.response.data);
    // The MFA gate caches its status forever; a new server session needs the code again.
    if (
      error?.response?.status === 403 &&
      error.response.data?.code === 'MFA_REQUIRED' &&
      !String(error.config?.url ?? '').includes('/auth/mfa')
    ) {
      // Lazy require, like authStore above: providers/queryClient must not load at import time.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { queryClient } =
        require('../providers/queryClient') as typeof import('../providers/queryClient');
      void queryClient.invalidateQueries({ queryKey: ['mfa-status'] });
    }
    if (error?.response?.status !== 401) return Promise.reject(error);

    const config = error.config as RetriableConfig | undefined;

    /**
     * A token the caller supplied itself was refused. That is an answer, not a dead session:
     * the OAuth hand-off asks this question precisely so it can reject a bad token. There is
     * nothing to refresh — the refresh cookie belongs to whatever session the device already
     * has, and using it here would sign the *previous* account back in — and nothing to tear
     * down, because a rejected hand-off must not log out whoever is currently signed in.
     */
    if (config?._callerSuppliedAuth) return Promise.reject(error);

    // A 401 from login/register is wrong credentials, not a dead session. Tearing the
    // session down here would also wipe a signed-in user who mistyped on a re-auth.
    if (isAuthEndpoint(config?.url)) return Promise.reject(error);

    // Already retried once with a fresh token and still refused: the session is gone.
    if (!config || config._retriedAfterRefresh) {
      void handleAuthFailure();
      return Promise.reject(error);
    }

    // Only refresh when the request actually presented a token. A 401 on a request
    // that carried no Authorization header means we are already signed out — and the
    // native cookie store can still hold a valid refresh cookie from the previous
    // session, so refreshing here would silently sign the old account back in.
    if (!config.headers?.Authorization) {
      void handleAuthFailure();
      return Promise.reject(error);
    }

    const token = await refreshAccessToken();
    if (!token) {
      void handleAuthFailure();
      return Promise.reject(error);
    }

    config._retriedAfterRefresh = true;
    if (config.headers) config.headers.Authorization = `Bearer ${token}`;
    return apiClient(config);
  }
);

// Failed (5xx / network) and slow calls → developer dashboard "Mobile App".
monitorAxios(apiClient);

export default apiClient;
