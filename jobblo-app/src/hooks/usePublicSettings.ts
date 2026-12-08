import { useQuery } from '@tanstack/react-query';
import apiClient from '../api/client';
import { queryKeys } from '../queryKeys';

/**
 * Admin-set business values (backend services/config/settings.js, GET /api/config/public):
 * the private free-contact limit, the SafePay percent and limit, and the «Haster» price and duration.
 * Labels only: the server always charges its own values.
 */
export type PublicSettings = {
  FREE_PRIVATE_JOB_PRICE_LIMIT: number;
  SAFEPAY_FEE_PERCENT: number;
  SAFEPAY_FEE_MIN_NOK: number;
  /** Highest agreed price for a SafePay job (20 000 kr for launch); 0 = no limit. */
  SAFEPAY_MAX_JOB_NOK: number;
  /** On: SafePay charges the provider's own account and the server decides the limit. */
  SAFEPAY_DIRECT_CHARGES_ENABLED: boolean;
  /** Admin switch: show the Vipps mark (the welcome logo strip) once Vipps payment is live. */
  VIPPS_PAYMENT_LIVE: boolean;
  URGENT_PRICE_NOK: number;
  URGENT_DURATION_MINUTES: number;
};

/** The server's defaults, used until the request answers (and if it fails). */
export const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  FREE_PRIVATE_JOB_PRICE_LIMIT: 5000,
  SAFEPAY_FEE_PERCENT: 3,
  SAFEPAY_FEE_MIN_NOK: 29,
  SAFEPAY_MAX_JOB_NOK: 20000,
  SAFEPAY_DIRECT_CHARGES_ENABLED: false,
  VIPPS_PAYMENT_LIVE: false,
  URGENT_PRICE_NOK: 39,
  URGENT_DURATION_MINUTES: 3 * 24 * 60,
};

export function usePublicSettings(): PublicSettings {
  const { data } = useQuery({
    queryKey: queryKeys.config.public,
    queryFn: async () => (await apiClient.get<PublicSettings>('/config/public')).data,
    staleTime: 1000 * 60 * 5,
  });
  return { ...DEFAULT_PUBLIC_SETTINGS, ...(data ?? {}) };
}

/** "3 dager" / "3 days", "24 timer" / "24 hours", "30 minutter" / "30 minutes". */
export function formatDuration(minutes: number, english = false): string {
  if (minutes % 1440 === 0) {
    const d = minutes / 1440;
    return english ? `${d} ${d === 1 ? 'day' : 'days'}` : `${d} ${d === 1 ? 'dag' : 'dager'}`;
  }
  if (minutes % 60 === 0) {
    const h = minutes / 60;
    return english ? `${h} ${h === 1 ? 'hour' : 'hours'}` : `${h} ${h === 1 ? 'time' : 'timer'}`;
  }
  return english ? `${minutes} minutes` : `${minutes} minutter`;
}
