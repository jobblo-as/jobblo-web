import { AppState, Platform, type AppStateStatus } from 'react-native';
import { focusManager, QueryClient } from '@tanstack/react-query';

/**
 * The app's single TanStack Query client.
 *
 * It lives here rather than in `AppProviders.tsx` to break a require cycle: the auth store
 * needs `queryClient` to drop cached data on logout, `AppProviders` needs the auth store to
 * hydrate the session, and Metro warned about the resulting
 * `authStore → AppProviders → authStore` loop. A cycle like that resolves to `undefined` for
 * whichever module happens to be evaluated second, which would have turned logout's cache
 * teardown into a silent no-op. This module imports nothing of ours, so it cannot cycle.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60 * 1000,
      // Keep visited screens in memory for 30 min so going back is instant (default 5 min).
      gcTime: 30 * 60 * 1000,
      // "Focus" is the app coming back to the foreground (focusManager below). Stale queries
      // of mounted screens refetch then; nothing was wired before, so a screen showed what it
      // had when the app went to the background until something else refetched it.
      refetchOnWindowFocus: true,
      retry: 1,
    },
  },
});

// React Native has no window focus: tell TanStack when the app is active.
if (Platform.OS !== 'web') {
  focusManager.setEventListener((setFocused) => {
    const sub = AppState.addEventListener('change', (state: AppStateStatus) =>
      setFocused(state === 'active')
    );
    return () => sub.remove();
  });
}
