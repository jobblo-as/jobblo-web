import mainLink from './mainURLs';

// ── Promotion (backend routes/promotion.js): Stripe Checkout since 2026-12-07 ──
// Separate from «Haster» (stripeAPI createUrgentPayment).

export type PromotionConfig = { enabled: boolean; priceNok: number; durationMinutes: number };
export type PromotionStatus = {
  reference: string;
  serviceId: string | null;
  prepaid: boolean;
  /**
   * Stripe: `paid` with no `serviceId` is a prepaid one («Nesten ferdig») waiting for its job;
   * `refunded` when that job was never published. Older Vipps purchases: `authorized` is the
   * reservation waiting for its job.
   */
  status:
    | 'pending'
    | 'authorized'
    | 'capturing'
    | 'paid'
    | 'cancelled'
    | 'expired'
    | 'refunding'
    | 'refunded';
  amountNok: number;
  promotedUntil: string | null;
};
export type PromotionStart = {
  reference: string;
  priceNok: number;
  /** Where the user pays (Stripe Checkout; absent when `alreadyPaid`). */
  redirectUrl?: string;
  /** Prepaid only: paid earlier and not used for a job yet; no new payment. */
  alreadyPaid?: boolean;
};

export const getPromotionConfig = async () =>
  (await mainLink.get<PromotionConfig>('/api/promotions/config')).data;

/**
 * Starts a payment (Stripe Checkout) for the user's own published job, or (no serviceId) a
 * prepaid one on «Nesten ferdig» that Stripe returns to the form with; publishing then uses it.
 * `returnTo: 'edit'`: a published job paid from its edit form, which Stripe returns to.
 */
export const startPromotion = async (serviceId?: string, returnTo?: 'edit') =>
  (
    await mainLink.post<PromotionStart>(
      '/api/promotions',
      serviceId ? { serviceId, ...(returnTo && { returnTo }) } : {}
    )
  ).data;

/** The server reads the payment at Stripe (never the redirect alone). */
export const refreshPromotion = async (reference: string) =>
  (await mainLink.post<PromotionStatus>(`/api/promotions/${encodeURIComponent(reference)}/refresh`))
    .data;
