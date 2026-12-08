import { safeLocalPath } from '../../utils/safeLocalPath';

/**
 * Where a social sign-in should land. Email login returns to `location.state.from` (the
 * page ProtectedRoute bounced the visitor from); a Vipps / Google / Apple sign-in leaves
 * the site, loses that state, and /oauth-success always went to /home. The path is kept
 * in sessionStorage across the round trip and read back once.
 */
const KEY = 'jobblo:oauthReturnTo';

export function rememberOAuthReturn(from: unknown): void {
  try {
    const path = safeLocalPath(from, '');
    if (path) sessionStorage.setItem(KEY, path);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the sign-in still works and lands on the fallback.
  }
}

export function takeOAuthReturn(fallback: string): string {
  try {
    const stored = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return safeLocalPath(stored, fallback);
  } catch {
    return fallback;
  }
}
