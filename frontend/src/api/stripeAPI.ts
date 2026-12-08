import mainLink from './mainURLs';

// ── Subscription (Stripe) ─────────────────────────────────────────────────────
export const getMySubscription = async () =>
  (await mainLink.get('/api/stripe/subscription')).data.subscription;

export const cancelSubscription = async () =>
  (await mainLink.post('/api/stripe/subscription/cancel')).data;

export const resumeSubscription = async () =>
  (await mainLink.post('/api/stripe/subscription/resume')).data;

export const cancelSubscriptionChange = async () =>
  (await mainLink.post('/api/stripe/subscription/change/cancel')).data;

export const openSubscriptionPortal = async () =>
  (await mainLink.post('/api/stripe/subscription/portal')).data;

export const getSubscriptionBillingHistory = async (mode = 'all') =>
  (await mainLink.get(`/api/stripe/subscription/billing-history?mode=${mode}`)).data;

export const previewSubscriptionChange = async (planId?: string) =>
  (await mainLink.post('/api/stripe/subscription/change/preview', { planId })).data;

export const changeSubscription = async (planId?: string) =>
  (await mainLink.post('/api/stripe/subscription/change', { planId })).data;

export const getSubscriptionInvoicePdf = async ({ id, mode }: { id: string; mode: string }) =>
  (
    await mainLink.get(
      `/api/stripe/subscription/invoices/${encodeURIComponent(id)}/pdf?mode=${mode}`
    )
  ).data;

export const createCheckoutSession = async (body: {
  planId: string;
  /** The buyer ticked «starts immediately» (angrerett); stored as proof on the server. */
  immediateStartConsent: boolean;
}) => (await mainLink.post('/api/stripe/create-checkout-session', body)).data;

export const getCheckoutSession = async <T = unknown>(sessionId: string) =>
  (await mainLink.get<T>(`/api/stripe/checkout-session/${sessionId}`)).data;

export const getUserTransactions = async (page: number, limit = 5) =>
  (await mainLink.get(`/api/transactions/user?page=${page}&limit=${limit}`)).data;

// ── Contacts ──────────────────────────────────────────────────────────────────
export const getContactEntitlements = async () =>
  (await mainLink.get('/api/stripe/v2/entitlements')).data;

/** How one application was paid for (GET /api/stripe/v2/contacts). */
export type ContactKind = 'included' | 'extra' | 'released' | 'reused' | 'free';

/** What can be bought now (GET /api/stripe/v2/contacts `extraOffer`); the server sets the price. */
export interface ExtraContactsOffer {
  available: boolean;
  reason: 'no_period' | 'disabled' | 'period_limit_reached' | 'checkout_open' | null;
  /** An unpaid checkout still open: not bought yet, but nothing else can be bought until it ends. */
  pending?: { quantity: number; expiresAt: string } | null;
  priceNok: number;
  maxPerPeriod: number;
  boughtThisPeriod: number;
  /** 1 to this many in one purchase (at most 10). */
  maxQuantity: number;
  balance: number;
  cooldownMinutes: number;
  /** The next bought contact can be used from then (ContactUnlock), or null. */
  unlockAt: string | null;
}

export interface MyContacts {
  current: {
    status: string;
    planType: 'private' | 'business';
    plan: { name: string } | null;
    includedContacts: number;
    remainingIncludedContacts: number;
    period: { start: string; end: string } | null;
  } | null;
  /** Bought contacts not used yet; they never expire. */
  extraBalance: number;
  extraOffer: ExtraContactsOffer | null;
  periods: {
    id: string;
    periodType: 'paid' | 'free';
    start: string;
    end: string;
    plan: { name: string; type: string } | null;
    included: number;
    includedUsed: number;
    includedLeft: number;
    extraPurchased: number;
    extraUsed: number;
    charged: number;
    free: number;
  }[];
  history: {
    id: string;
    createdAt: string;
    status: string;
    job: { id: string; title: string; price: number | null } | null;
    contact: ContactKind;
  }[];
  purchases: {
    id: string;
    createdAt: string;
    status: string;
    amountNok: number;
    quantity: number;
    consumedCount: number;
    job: { id: string; title: string } | null;
    paidAt: string | null;
    /** The applications that used its contacts. */
    jobRequestIds: string[];
  }[];
}

/** Buy 1–10 extra contacts from «Kontakter»; Stripe returns to /settings/contacts. */
export const buyExtraContacts = async (quantity: number) =>
  (
    await mainLink.post<{ url: string; sessionId: string }>(
      '/api/stripe/create-extra-contact-payment',
      { quantity }
    )
  ).data;

export const getMyContacts = async () =>
  (await mainLink.get<MyContacts>('/api/stripe/v2/contacts')).data;

/** Back to the user's own open checkout: { url } while open, { status } if it ended or was paid. */
export const resumeExtraContactPayment = async () =>
  (
    await mainLink.post<{ url?: string; sessionId?: string; status?: string }>(
      '/api/stripe/extra-contact/resume'
    )
  ).data;

/** End the user's own open checkout; { status: 'paid' } when it was paid meanwhile. */
export const cancelExtraContactPayment = async () =>
  (await mainLink.post<{ status: string }>('/api/stripe/extra-contact/cancel')).data;

export const getExtraContactStatus = async (sessionId: string) =>
  (await mainLink.get<{ status: string }>(`/api/stripe/extra-contact-status/${sessionId}`)).data;

// ── Hast (urgent mark, 39 kr) ─────────────────────────────────────────────────
// Without a serviceId it is prepaid: Stripe returns to "Nesten ferdig" before publishing.
export const createUrgentPayment = async (serviceId?: string) =>
  (
    await mainLink.post<{ url?: string; alreadyPaid?: boolean; purchaseId?: string }>(
      '/api/stripe/create-urgent-payment',
      { serviceId }
    )
  ).data;

export const getUrgentStatus = async (sessionId: string) =>
  (
    await mainLink.get<{ status: string; purchaseId: string }>(
      `/api/stripe/urgent-status/${sessionId}`
    )
  ).data;

// ── Stripe Connect (payouts) ──────────────────────────────────────────────────
export const getConnectStatus = async <T = { payoutReady?: boolean }>() =>
  (await mainLink.get<T>('/api/connect/status')).data;

export const refreshConnectStatus = async () => (await mainLink.post('/api/connect/refresh')).data;

export const createConnectAccountLink = async () =>
  (await mainLink.post<{ url?: string }>('/api/connect/account-link')).data;
