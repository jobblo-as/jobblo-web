/**
 * Where to go after logging in when a logged-out screen asked for a page first (the welcome
 * screen's «Sett opp utbetaling»: `/(auth)/login?next=payout`). Only these known pages, never a
 * route taken from the param itself. Unknown or missing: null (the usual home screen).
 */
const NEXT_ROUTES = {
  payout: '/profile/settings/payout',
} as const;

export type NextKey = keyof typeof NEXT_ROUTES;

export function afterLoginRoute(next: unknown): (typeof NEXT_ROUTES)[NextKey] | null {
  return typeof next === 'string' && Object.prototype.hasOwnProperty.call(NEXT_ROUTES, next)
    ? NEXT_ROUTES[next as NextKey]
    : null;
}
