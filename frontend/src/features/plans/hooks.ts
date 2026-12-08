import { useQuery } from '@tanstack/react-query';
import { getConfigByKey, getPlans, getPublicSettings, type PublicSettings } from './api';
import type { Plan } from '../plans/types';

export const usePlans = () => {
  return useQuery<Plan[]>({
    queryKey: ['plans'],
    queryFn: getPlans,

    staleTime: 1000 * 60 * 5,
    gcTime: 1000 * 60 * 60,

    refetchOnWindowFocus: false,
    refetchOnMount: false,

    select: (data) => data?.filter((plan) => plan.isActive),
  });
};

export const useConfigByKey = (key: string) =>
  useQuery<{ value?: unknown } | null>({
    queryKey: ['config', key],
    queryFn: () => getConfigByKey(key),
    staleTime: 1000 * 60 * 5,
  });

/** The server's defaults, used until /api/config/public answers (and if it fails). */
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

/** "3 dager", "24 timer", "30 minutter": the «Haster» duration in words. */
export const formatDuration = (minutes: number): string => {
  if (minutes % 1440 === 0) return `${minutes / 1440} ${minutes === 1440 ? 'dag' : 'dager'}`;
  if (minutes % 60 === 0) return `${minutes / 60} ${minutes === 60 ? 'time' : 'timer'}`;
  return `${minutes} minutter`;
};

/** Admin-set limit, SafePay % and «Haster» price. Always returns numbers (defaults first). */
export const usePublicSettings = (): PublicSettings => {
  const { data } = useQuery({
    queryKey: ['config', 'public'],
    queryFn: getPublicSettings,
    staleTime: 1000 * 60 * 5,
  });
  return { ...DEFAULT_PUBLIC_SETTINGS, ...(data ?? {}) };
};
