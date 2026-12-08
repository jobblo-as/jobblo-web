import apiClient from '../api/client';
import type { ContactEntitlements } from '../utils/contactUsage';

/**
 * Entitlements exactly as declared by backend/models/SubscriptionPlan.js.
 *
 * `freeContact` and `radius` are the only required fields; everything else has a
 * schema default, so it is present on documents created through Mongoose but is
 * typed optional here to stay safe against older rows written before a field
 * existed.
 */
export type PlanEntitlements = {
  freeContact: number;
  radius: number;
  numberOfCustomers?: number;
  maxJobsValue?: number;
  perContactPrice?: number;
  ContactUnlock?: number;
  maxContact?: number;
  visibilityLevel?: number;
  locationPrecision?: 'exact' | 'approximate';
  hasBadge?: boolean;
  hasAnalytics?: boolean;
};

/**
 * A subscription plan as the backend actually stores it.
 *
 * NOTE: the web client's `Plan` type (frontend/src/features/plans/types.ts) also
 * declares `features`, `freeViews` and `pricePerExtraView`. Those fields do NOT
 * exist on backend/models/SubscriptionPlan.js and are always undefined at
 * runtime, so they are deliberately omitted here. `featuresText` is the real
 * feature list.
 */
export type SubscriptionPlan = {
  _id: string;
  name: string;
  price: number;
  type: 'private' | 'business';
  entitlements: PlanEntitlements;
  featuresText: string[];
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
};

/**
 * GET /api/plans — public endpoint (no authentication).
 *
 * Two shape quirks that callers must not forget:
 *  1. The controller responds with a BARE ARRAY, not `{ plans: [...] }`.
 *  2. It returns inactive plans too (`SubscriptionPlan.find()` with no filter),
 *     because the same endpoint serves the admin UI. Filtering `isActive`
 *     is the client's job — see `usePlans`.
 */
export async function getPlans(): Promise<SubscriptionPlan[]> {
  const response = await apiClient.get<SubscriptionPlan[]>('/plans');
  return Array.isArray(response.data) ? response.data : [];
}

/** GET /api/stripe/v2/entitlements — the signed-in user's included contacts this period. */
export async function getContactEntitlements(): Promise<ContactEntitlements> {
  const response = await apiClient.get<ContactEntitlements>('/stripe/v2/entitlements');
  return response.data;
}

/** How one application was paid for (GET /api/stripe/v2/contacts). */
export type ContactKind = 'included' | 'extra' | 'released' | 'reused' | 'free';

export type MyContacts = {
  current:
    | (ContactEntitlements & {
        planType: 'private' | 'business';
        plan: { name: string } | null;
        period: { start: string; end: string } | null;
      })
    | null;
  /** Bought contacts not used yet; they never expire. */
  extraBalance: number;
  /** What can be bought now; the server sets the price. */
  extraOffer: {
    available: boolean;
    reason: 'no_period' | 'disabled' | 'period_limit_reached' | 'checkout_open' | null;
    /** An unpaid checkout still open: not bought yet; nothing else can be bought until it ends. */
    pending?: { quantity: number; expiresAt: string } | null;
    priceNok: number;
    maxPerPeriod: number;
    boughtThisPeriod: number;
    maxQuantity: number;
    unlockAt: string | null;
  } | null;
  periods: {
    id: string;
    start: string;
    end: string;
    included: number;
    includedUsed: number;
  }[];
  history: {
    id: string;
    createdAt: string;
    status: string;
    job: { id: string; title: string } | null;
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
  }[];
};

/** GET /api/stripe/v2/contacts — balance, applications and purchases for «Kontakter». */
export async function getMyContacts(): Promise<MyContacts> {
  const response = await apiClient.get<MyContacts>('/stripe/v2/contacts');
  return response.data;
}
