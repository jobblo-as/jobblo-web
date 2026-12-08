import mainLink from '../../api/mainURLs';

export const getPlans = async () => {
  const res = await mainLink.get('/api/plans');
  return res.data;
};

export const updatePlan = async (id: string, data: Record<string, unknown>) => {
  const res = await mainLink.put(`/api/plans/${id}`, data);
  return res.data;
};

/** New monthly price: the server creates the Stripe Prices first; refused with live subscribers. */
export const updatePlanPrice = async (id: string, price: number) => {
  const res = await mainLink.put(`/api/plans/${id}/price`, { price });
  return res.data as { from: number; to: number; modes: string[] };
};

export const getConfigs = async () => {
  const res = await mainLink.get('/api/config');
  return res.data;
};

export const getConfigByKey = async (key: string) => {
  const res = await mainLink.get(`/api/config/${key}`);
  return res.data;
};

export const updateConfig = async (key: string, value: unknown) => {
  const res = await mainLink.post('/api/config/update', { key, value });
  return res.data;
};

export const initializeConfigs = async () => {
  const res = await mainLink.post('/api/config/initialize');
  return res.data;
};

/** Business settings anyone may read (free-contact limit, SafePay %, «Haster» price). */
export type PublicSettings = {
  FREE_PRIVATE_JOB_PRICE_LIMIT: number;
  SAFEPAY_FEE_PERCENT: number;
  SAFEPAY_FEE_MIN_NOK: number;
  /** Highest agreed price for a SafePay job (20 000 kr for launch); 0 = no limit. */
  SAFEPAY_MAX_JOB_NOK: number;
  /** Point 2: jobs charged on the provider's own Stripe account; the server then decides the limit. */
  SAFEPAY_DIRECT_CHARGES_ENABLED: boolean;
  /** Admin switch: show the Vipps mark (landing, footer) once Vipps payment is live. */
  VIPPS_PAYMENT_LIVE: boolean;
  URGENT_PRICE_NOK: number;
  URGENT_DURATION_MINUTES: number;
};

export const getPublicSettings = async (): Promise<PublicSettings> =>
  (await mainLink.get('/api/config/public')).data;
