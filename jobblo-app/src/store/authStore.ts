import { create } from 'zustand';
import { queryClient } from '../providers/queryClient';
import { destroyChatSocket } from '../services/chatSocket.service';
import {
  deactivateRegisteredPushToken,
  dismissDeliveredNotifications,
} from '../services/pushNotifications.service';
import { authStorage as storage } from '../utils/authStorage';
import { clearUserDrafts } from '../utils/draftStorage';

type AuthUser = Record<string, unknown> | null;

function userId(user: AuthUser) {
  return user && typeof user._id === 'string' ? user._id : null;
}

async function clearAuthenticatedSession(previousUser: AuthUser) {
  await deactivateRegisteredPushToken().catch(() => undefined);
  await dismissDeliveredNotifications().catch(() => undefined);
  await clearUserDrafts(userId(previousUser)).catch(() => undefined);
  await queryClient.cancelQueries();
  queryClient.removeQueries();
  destroyChatSocket();
  // The half-written "Legg ut" listing lives in memory, not in the query cache: without this
  // the next account saw it, and autosave PUT the old account's draft (404).
  // Lazy require: post-job → createJob.service → api/client → authStore would be a cycle.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  (
    require('../features/post-job/draftSync') as typeof import('../features/post-job/draftSync')
  ).forgetDraftsForSignOut();
}

type AuthState = {
  token: string | null;
  user: AuthUser;
  isAuthenticated: boolean;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  login: (token: string, user: AuthUser) => Promise<void>;
  logout: () => Promise<void>;
  updateUser: (patch: Record<string, unknown>) => Promise<void>;
};

export const useAuthStore = create<AuthState>((set, get) => ({
  token: null,
  user: null,
  isAuthenticated: false,
  hydrated: false,

  hydrate: async () => {
    try {
      const [token, user] = await Promise.all([storage.getItem('token'), storage.getItem('user')]);

      if (!token) {
        set({ token: null, user: null, isAuthenticated: false, hydrated: true });
        return;
      }

      // Parsed separately and deliberately non-fatally: the token is what authenticates the
      // session, the cached user object is only a render convenience that the profile query
      // refetches anyway. A corrupt blob here used to fall into the catch below and sign a
      // perfectly valid session out.
      let parsedUser: AuthUser = null;
      if (user) {
        try {
          parsedUser = JSON.parse(user) as AuthUser;
        } catch {
          await storage.removeItem('user');
        }
      }

      set({
        token,
        user: parsedUser,
        isAuthenticated: true,
        hydrated: true,
      });

      // No usable cached user (missing or corrupt): read the profile now. Without an `_id` the
      // realtime sockets never subscribed, the order screens said "Ikke tilgang", and the terms
      // screen rebuilt a user with no id (rescan P-19).
      if (!parsedUser || typeof parsedUser._id !== 'string') {
        void (async () => {
          try {
            // Required here, not at the top: auth.service → api/client → this store.
            const { fetchProfileWithToken } = require('../services/auth.service');
            const profile = await fetchProfileWithToken(token);
            if (get().token !== token || !profile || typeof profile._id !== 'string') return;
            await storage.setItem('user', JSON.stringify(profile));
            set({ user: profile });
          } catch {
            // Offline or signed out: the next authenticated call repairs it.
          }
        })();
      }
    } catch (error) {
      console.warn('Unable to hydrate auth state', error);
      set({ token: null, user: null, isAuthenticated: false, hydrated: true });
    }
  },

  login: async (token, user) => {
    if (userId(get().user) && userId(get().user) !== userId(user)) {
      await clearAuthenticatedSession(get().user);
    }
    await Promise.all([
      storage.setItem('token', token),
      // `?? null` keeps this a valid string write: AsyncStorage rejects a non-string value,
      // and `JSON.stringify(undefined)` returns undefined rather than a string.
      storage.setItem('user', JSON.stringify(user ?? null)),
    ]);

    set({ token, user, isAuthenticated: true, hydrated: true });
  },

  logout: async () => {
    // First, while the session is still valid: stop this device's push notifications. Done
    // after logoutUser() it ran with a dead session, got a 401 that was swallowed, and the
    // phone kept showing the previous user's messages (security review H2).
    await deactivateRegisteredPushToken().catch(() => undefined);
    // Then, best-effort: this is what deletes the server session and
    // invalidates the 7-day refresh cookie held by the native cookie store. Clearing only
    // local storage would leave a resumable session behind. A network failure must still
    // let the user sign out locally, so the result is ignored.
    //
    // Lazy require, matching src/api/client.ts: a static import here would close the
    // authStore → auth.service → api/client → authStore cycle at module load time.
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { logoutUser } =
        require('../services/auth.service') as typeof import('../services/auth.service');
      await logoutUser();
    } catch {
      // Offline, or the session was already gone server-side. Sign out locally regardless.
    }
    // Signed out first: queries gated on isAuthenticated stop before the cache is cleared
    // (a refetch landing in between brought the old account's data back).
    const previousUser = get().user;
    await storage.removeItem('token');
    await storage.removeItem('user');
    set({ token: null, user: null, isAuthenticated: false, hydrated: true });
    await clearAuthenticatedSession(previousUser);
  },

  updateUser: async (patch) => {
    const currentUser = get().user ?? {};
    const nextUser = { ...currentUser, ...patch };

    await storage.setItem('user', JSON.stringify(nextUser));
    set({ user: nextUser, hydrated: true });
  },
}));

export type { AuthUser };
