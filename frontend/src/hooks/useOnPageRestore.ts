import { useEffect, useRef } from 'react';

/**
 * Runs `onRestore` when the browser shows this page again from its back/forward cache (Back
 * from Stripe, Vipps or BankID). Such a page comes back exactly as it was left, so a button
 * that was spinning on its way out stays spinning and locked until the page is reloaded.
 */
export function useOnPageRestore(onRestore: () => void) {
  const latest = useRef(onRestore);
  useEffect(() => {
    latest.current = onRestore;
  });
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) latest.current();
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);
}
