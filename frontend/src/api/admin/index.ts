import mainLink from '../mainURLs';
import type {
  AdminUsersQuery,
  ApiResponse,
  DashboardOverview,
  AdminUser,
  Pagination,
} from '../../types/admin';

// ── helpers ──────────────────────────────────────────────────────────────────
function toParams(query: Record<string, unknown>): string {
  const p = new URLSearchParams();
  Object.entries(query).forEach(([k, v]) => {
    if (v !== undefined && v !== '') p.set(k, String(v));
  });
  return p.toString();
}

// ── Dashboard ─────────────────────────────────────────────────────────────────
export const fetchDashboardOverview = async (): Promise<DashboardOverview> => {
  const res = await mainLink.get<ApiResponse<DashboardOverview>>('/api/admin/overview');
  return res.data.data;
};

// ── Users ─────────────────────────────────────────────────────────────────────
export const fetchAdminUsers = async (
  query: AdminUsersQuery = {}
): Promise<{ users: AdminUser[]; pagination: Pagination }> => {
  const res = await mainLink.get<ApiResponse<{ users: AdminUser[] }>>(
    `/api/admin/users?${toParams(query as Record<string, unknown>)}`
  );
  return { users: res.data.data.users, pagination: res.data.pagination! };
};

export const createAdminUser = async (payload: {
  name: string;
  email: string;
  phone?: string;
  password: string;
  role: string;
}): Promise<AdminUser> => {
  const res = await mainLink.post<ApiResponse<{ user: AdminUser }>>('/api/admin/users', payload);
  return res.data.data.user;
};

/** Granting superAdmin needs `stepUpToken` (emailed one-time code, see StepUpProvider). */
export const changeUserRole = async (
  id: string,
  role: string,
  stepUpToken?: string
): Promise<AdminUser> => {
  const res = await mainLink.put<ApiResponse<{ user: AdminUser }>>(
    `/api/admin/users/${id}/role`,
    { role },
    stepUpToken ? { headers: { 'X-Step-Up-Token': stepUpToken } } : undefined
  );
  return res.data.data.user;
};

export const updateUserStatus = async (id: string, accountStatus: string): Promise<AdminUser> => {
  const res = await mainLink.put<ApiResponse<{ user: AdminUser }>>(
    `/api/admin/users/${id}/status`,
    { accountStatus }
  );
  return res.data.data.user;
};

export const verifyUser = async (id: string): Promise<AdminUser> => {
  const res = await mainLink.put<ApiResponse<{ user: AdminUser }>>(
    `/api/admin/users/${id}/verify`,
    {}
  );
  return res.data.data.user;
};

// ── Orders ────────────────────────────────────────────────────────────────────
export interface AdminOrdersQuery {
  page?: number;
  limit?: number;
  status?: string;
  paymentStatus?: string;
  customerId?: string;
  providerId?: string;
  serviceId?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortOrder?: string;
}

export interface AdminOrder {
  _id: string;
  status: string;
  paymentStatus: string;
  /** An open or pending Stripe Checkout blocks cancelling. */
  checkoutSessionStatus?: string;
  agreedPrice?: number;
  initialPrice?: number;
  scheduledDate?: string;
  createdAt: string;
  updatedAt: string;
  customerId?: { _id: string; name: string; email: string; avatarUrl?: string };
  providerId?: { _id: string; name: string; email: string; avatarUrl?: string };
  serviceId?: { _id: string; title: string; price: number; status: string };
}

export const fetchAdminOrders = async (
  query: AdminOrdersQuery = {}
): Promise<{ orders: AdminOrder[]; pagination: Pagination }> => {
  const res = await mainLink.get<ApiResponse<{ orders: AdminOrder[] }>>(
    `/api/admin/orders?${toParams(query as Record<string, unknown>)}`
  );
  return { orders: res.data.data.orders, pagination: res.data.pagination! };
};

export const cancelAdminOrder = async (id: string): Promise<AdminOrder> => {
  const res = await mainLink.put<ApiResponse<{ order: AdminOrder }>>(
    `/api/admin/orders/${id}/status`,
    { status: 'cancelled' }
  );
  return res.data.data.order;
};

// ── Services ──────────────────────────────────────────────────────────────────
export interface AdminServicesQuery {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  category?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortOrder?: string;
}

export interface AdminService {
  _id: string;
  title: string;
  description?: string;
  price: number;
  hourlyRate?: number;
  paymentType?: string;
  status: string;
  categories: string[];
  tags?: string[];
  images?: string[];
  views: number;
  urgent?: boolean;
  promoted?: boolean;
  maxApplicants?: number;
  equipment?: string;
  fromDate?: string;
  toDate?: string;
  location?: { address?: string; city?: string; coordinates?: number[] };
  createdAt: string;
  updatedAt: string;
  userId?: { _id: string; name: string; email: string; avatarUrl?: string; role: string };
}

export const fetchAdminServices = async (
  query: AdminServicesQuery = {}
): Promise<{ services: AdminService[]; pagination: Pagination }> => {
  const res = await mainLink.get<ApiResponse<{ services: AdminService[] }>>(
    `/api/admin/services?${toParams(query as Record<string, unknown>)}`
  );
  return { services: res.data.data.services, pagination: res.data.pagination! };
};

export const updateServiceStatus = async (id: string, status: string): Promise<AdminService> => {
  const res = await mainLink.put<ApiResponse<{ service: AdminService }>>(
    `/api/admin/services/${id}/status`,
    { status }
  );
  return res.data.data.service;
};

export const deleteAdminService = async (id: string): Promise<void> => {
  await mainLink.delete(`/api/admin/services/${id}`);
};

// ── Reviews ───────────────────────────────────────────────────────────────────
export interface AdminReview {
  _id: string;
  rating: number;
  comment?: string;
  revieweeRole: string;
  createdAt: string;
  reviewerId?: { _id: string; name: string; email: string; avatarUrl?: string };
  revieweeId?: { _id: string; name: string; email: string; avatarUrl?: string };
  serviceId?: { _id: string; title: string };
}

export interface AdminReviewsQuery {
  page?: number;
  limit?: number;
  rating?: number;
  reviewerId?: string;
  dateFrom?: string;
  dateTo?: string;
  sortOrder?: string;
}

export const fetchAdminReviews = async (
  query: AdminReviewsQuery = {}
): Promise<{ reviews: AdminReview[]; pagination: Pagination }> => {
  const res = await mainLink.get<ApiResponse<{ reviews: AdminReview[] }>>(
    `/api/admin/reviews?${toParams(query as Record<string, unknown>)}`
  );
  return { reviews: res.data.data.reviews, pagination: res.data.pagination! };
};

export const deleteAdminReview = async (id: string): Promise<void> => {
  await mainLink.delete(`/api/admin/reviews/${id}`);
};

// ── Categories ────────────────────────────────────────────────────────────────
export interface AdminCategory {
  _id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
}

export interface AdminCategoriesQuery {
  page?: number;
  limit?: number;
  search?: string;
  isActive?: string;
}

export const fetchAdminCategories = async (
  query: AdminCategoriesQuery = {}
): Promise<{ categories: AdminCategory[]; pagination: Pagination }> => {
  const res = await mainLink.get<ApiResponse<{ categories: AdminCategory[] }>>(
    `/api/admin/categories?${toParams(query as Record<string, unknown>)}`
  );
  return { categories: res.data.data.categories, pagination: res.data.pagination! };
};

export const createAdminCategory = async (payload: {
  name: string;
  icon?: string;
  sortOrder?: number;
}): Promise<AdminCategory> => {
  const res = await mainLink.post<ApiResponse<{ category: AdminCategory }>>(
    '/api/admin/categories',
    payload
  );
  return res.data.data.category;
};

export const updateAdminCategory = async (
  id: string,
  payload: Partial<AdminCategory>
): Promise<AdminCategory> => {
  const res = await mainLink.put<ApiResponse<{ category: AdminCategory }>>(
    `/api/admin/categories/${id}`,
    payload
  );
  return res.data.data.category;
};

export const toggleAdminCategory = async (id: string): Promise<AdminCategory> => {
  const res = await mainLink.put<ApiResponse<{ category: AdminCategory }>>(
    `/api/admin/categories/${id}/toggle`,
    {}
  );
  return res.data.data.category;
};

export const deleteAdminCategory = async (id: string): Promise<void> => {
  await mainLink.delete(`/api/admin/categories/${id}`);
};

// ── Transactions ──────────────────────────────────────────────────────────────
export interface AdminTransaction {
  _id: string;
  amount: number;
  currency: string;
  status: string;
  type: string;
  planName: string;
  planType: string;
  discountAmount: number;
  discountCoupon?: string;
  refunded: boolean;
  createdAt: string;
  userId?: { _id: string; name: string; email: string };
}

export interface AdminTransactionsQuery {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  type?: string;
  dateFrom?: string;
  dateTo?: string;
  sortOrder?: string;
}

export const fetchAdminTransactions = async (
  query: AdminTransactionsQuery = {}
): Promise<{ transactions: AdminTransaction[]; pagination: Pagination }> => {
  const res = await mainLink.get<ApiResponse<{ transactions: AdminTransaction[] }>>(
    `/api/admin/transactions?${toParams(query as Record<string, unknown>)}`
  );
  return { transactions: res.data.data.transactions, pagination: res.data.pagination! };
};

// ── Activity Log ──────────────────────────────────────────────────────────────

// ── Page-level admin endpoints (edit job, notifications, shop, vouchers, billing) ──
export const fetchAdminServiceById = async (id: string) => {
  const res = await mainLink.get(`/api/admin/services/${id}`);
  return res.data.data.service;
};

export const updateAdminServiceForm = (id: string, formData: FormData) =>
  mainLink.put(`/api/admin/services/${id}`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });

export const fetchSystemHistory = async (page: number, limit = 5) =>
  (await mainLink.get(`/api/admin/system-history?page=${page}&limit=${limit}`)).data;

export const sendSystemNotification = async (payload: Record<string, unknown>) =>
  (await mainLink.post('/api/notifications/system', payload)).data;

// ── Shop (moved from ShopAdminPage) ──────────────────────────────────────────
export interface ShopItem {
  _id: string;
  title: string;
  description: string;
  coins: number;
  category: 'coins' | 'premium' | 'feature';
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ShopForm {
  title: string;
  description: string;
  coins: string;
  category: 'coins' | 'premium' | 'feature';
}

export const fetchShopItems = async (page: number) => {
  const resp = await mainLink.get(`/api/admin/shop?page=${page}&limit=15`);
  return { items: resp.data.data.items as ShopItem[], pagination: resp.data.pagination };
};

export const createShopItem = async (payload: ShopForm) => {
  const resp = await mainLink.post('/api/admin/shop', {
    ...payload,
    coins: parseInt(payload.coins, 10) || 0,
  });
  return resp.data;
};

export const updateShopItem = async (id: string, payload: ShopForm) => {
  const resp = await mainLink.put(`/api/admin/shop/${id}`, {
    ...payload,
    coins: parseInt(payload.coins, 10) || 0,
  });
  return resp.data;
};

export const toggleShopItem = async (id: string) => {
  const resp = await mainLink.put(`/api/admin/shop/${id}/toggle`);
  return resp.data;
};

export const deleteShopItem = async (id: string) => {
  await mainLink.delete(`/api/admin/shop/${id}`);
};

// ── Subscription billing + promotion codes ───────────────────────────────────
export const fetchSubscriptionBillingSummary = async (mode: string) =>
  (await mainLink.get(`/api/admin/billing/subscriptions/summary?mode=${mode}`)).data;

export const fetchPromotionCodes = async <T = unknown>(): Promise<{
  vouchers: T[];
  mode: string;
}> => {
  const resp = await mainLink.get('/api/admin/promotion-codes');
  return { vouchers: resp.data.promotions, mode: resp.data.mode };
};

export const deactivatePromotionCode = (id: string) =>
  mainLink.post(`/api/admin/promotion-codes/${id}/deactivate`);

export const createPromotionCode = (payload: Record<string, unknown>) =>
  mainLink.post('/api/admin/promotion-codes', payload);

// ── Kontakter (subscription contacts: balance, free / charged, history; read-only) ─────────
export type AdminContactPeriod = {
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
};

export type AdminContactUser = { id: string; name: string; email: string; planType: string };

export type AdminContactsList = {
  summary: {
    users: number;
    included: number;
    includedUsed: number;
    extraPurchased: number;
    extraUsed: number;
    extraBoughtThisMonth: number;
    extraRevenueThisMonthNok: number;
  };
  users: Array<AdminContactPeriod & { user: AdminContactUser }>;
};

export type AdminUserContacts = {
  user: AdminContactUser;
  periods: AdminContactPeriod[];
  history: Array<{
    id: string;
    createdAt: string;
    status: string;
    job: { id: string; title: string; price: number | null; paymentType: string } | null;
    contact: 'included' | 'extra' | 'free' | 'released' | 'reused';
  }>;
  purchases: Array<{
    id: string;
    createdAt: string;
    status: string;
    amountNok: number;
    stripeMode: string;
    job: { id: string; title: string } | null;
  }>;
};

export const fetchAdminContacts = async (query: {
  page: number;
  limit: number;
  search?: string;
  planType?: string;
}): Promise<{ data: AdminContactsList; pagination: Pagination }> => {
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
  if (query.search) params.set('search', query.search);
  if (query.planType) params.set('planType', query.planType);
  return (await mainLink.get(`/api/admin/contacts?${params}`)).data;
};

export const fetchAdminUserContacts = async (userId: string): Promise<AdminUserContacts> =>
  (await mainLink.get(`/api/admin/contacts/users/${encodeURIComponent(userId)}`)).data.data;

// ── Nøkkeltall (finance KPIs: MRR, subscribers per package, contacts, promotions, refunds) ──
type PromotionKpi = { boughtThisMonth: number; revenueThisMonthNok: number; activeNow: number };

export type AdminFinanceKpis = {
  mode: 'live' | 'test' | 'all';
  mrr: number;
  subscribers: number;
  byStatus: { active: number; past_due: number; canceling: number };
  /** Card (Stripe) and Vipps plans apart; `subscribers` and `mrr` above count both. */
  subscriptionsByProvider?: {
    stripe: { subscribers: number; mrr: number };
    vipps: { subscribers: number; mrr: number };
  };
  /** Plans paid with Vipps, and the monthly charges Vipps took this calendar month. */
  vippsSubscriptions?: {
    subscribers: number;
    mrr: number;
    paymentsThisMonth: number;
    revenueThisMonthNok: number;
  };
  packages: Array<{
    planId: string;
    name: string;
    type: string;
    price: number;
    subscribers: number;
    mrr: number;
    free?: boolean;
  }>;
  contacts: {
    paid: number;
    includedUsed: number;
    extraUsed: number;
    applicationsThisMonth: number;
    freeApprox: number;
  };
  /** Both products together, and each on its own: «Haster» (Stripe) and «Fremheving» (Vipps). */
  promotions: PromotionKpi & { urgent: PromotionKpi; vipps: PromotionKpi };
  refunds: {
    safePayCount: number;
    safePayNok: number;
    promotionCount: number;
    promotionNok: number;
    totalNok: number;
  };
};

export const fetchAdminFinanceKpis = async (mode: string): Promise<AdminFinanceKpis> =>
  (await mainLink.get(`/api/admin/finance/kpis?mode=${encodeURIComponent(mode)}`)).data.data;

// ── Promotering («Haster»): active posts with start/expiry, and purchases (read-only) ────────
export type AdminActivePromotion = {
  job: { id: string; title: string; status: string };
  owner: { id: string; name: string; email: string } | null;
  source: 'purchase' | 'admin';
  /** How a purchase was paid (Stripe since 2026-12-07); null for a mark set by an admin. */
  provider: 'stripe' | 'vipps' | null;
  start: string | null;
  expiry: string | null;
  neverExpires: boolean;
  amountNok: number | null;
  stripeMode: string | null;
};

export type AdminActivePromotions = {
  durationMinutes: number;
  summary: {
    active: number;
    expiringWithin24h: number;
    neverExpires: number;
    unusedPrepaid: number;
  };
  rows: AdminActivePromotion[];
};

export type AdminPromotionPurchase = {
  id: string;
  status: string;
  amountNok: number;
  stripeMode: string;
  createdAt: string;
  paidAt: string | null;
  refundedAt: string | null;
  start: string | null;
  user: { id: string; name: string; email: string } | null;
  job: { id: string; title: string; urgentUntil: string | null } | null;
};

export const fetchAdminActivePromotions = async (): Promise<AdminActivePromotions> =>
  (await mainLink.get('/api/admin/promotions/active')).data.data;

export const fetchAdminPromotionPurchases = async (query: {
  page: number;
  limit: number;
  status?: string;
}): Promise<{ data: { purchases: AdminPromotionPurchase[] }; pagination: Pagination }> => {
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
  if (query.status) params.set('status', query.status);
  return (await mainLink.get(`/api/admin/promotions/purchases?${params}`)).data;
};

// ── Fremheving (Vipps): promoted («Sponset») posts and every Vipps payment (read-only) ────────
export type AdminVippsActivePromotion = {
  job: { id: string; title: string; status: string };
  owner: { id: string; name: string; email: string } | null;
  source: 'purchase' | 'admin';
  /** How a purchase was paid (Stripe since 2026-12-07); null for a mark set by an admin. */
  provider: 'stripe' | 'vipps' | null;
  start: string | null;
  expiry: string | null;
  neverExpires: boolean;
  amountNok: number | null;
  vippsMode: string | null;
  prepaid: boolean;
};

export type AdminVippsActivePromotions = {
  priceNok: number;
  durationMinutes: number;
  summary: {
    active: number;
    expiringWithin24h: number;
    neverExpires: number;
    /** Prepaid on «Nesten ferdig», reserved at Vipps, job not published yet. */
    reservedUnused: number;
    inProgress: number;
    paidThisMonth: number;
    revenueThisMonthNok: number;
  };
  rows: AdminVippsActivePromotion[];
};

export type AdminVippsPromotionPayment = {
  id: string;
  reference: string;
  status: string;
  prepaid: boolean;
  amountNok: number;
  /** Stripe since 2026-12-07; older purchases are Vipps. */
  provider: 'stripe' | 'vipps';
  /** The payment's mode (test/live), Vipps or Stripe. */
  vippsMode: string | null;
  vippsState: string | null;
  pspReference: string | null;
  createdAt: string;
  authorizedAt: string | null;
  paidAt: string | null;
  endedAt: string | null;
  start: string | null;
  expiry: string | null;
  user: { id: string; name: string; email: string } | null;
  job: { id: string; title: string } | null;
};

export const fetchAdminVippsActivePromotions = async (): Promise<AdminVippsActivePromotions> =>
  (await mainLink.get('/api/admin/promotions/vipps/active')).data.data;

export const fetchAdminVippsPromotionPayments = async (query: {
  page: number;
  limit: number;
  status?: string;
}): Promise<{ data: { purchases: AdminVippsPromotionPayment[] }; pagination: Pagination }> => {
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
  if (query.status) params.set('status', query.status);
  return (await mainLink.get(`/api/admin/promotions/vipps/purchases?${params}`)).data;
};

// ── Priser og grenser (business settings, spec section 8) ─────────────────────────────────────
export type AdminBusinessSetting = {
  key: string;
  /** 'number' (unit, bounds), 'boolean' (an on/off switch) or 'text' (an id; empty is off). */
  type: 'number' | 'boolean' | 'text';
  label: string;
  description: string;
  unit?: string;
  integer?: boolean;
  min?: number;
  max?: number;
  default: number | boolean | string;
  value: number | boolean | string;
  isDefault: boolean;
  updatedAt: string | null;
};

export type AdminSettingChange = {
  id: string;
  at: string;
  admin: { name: string; email: string } | null;
  key: string | null;
  from: unknown;
  to: unknown;
  description: string;
};

export const fetchAdminBusinessSettings = async (): Promise<{
  settings: AdminBusinessSetting[];
  history: AdminSettingChange[];
}> => (await mainLink.get('/api/admin/settings')).data.data;

export const updateAdminBusinessSetting = async (key: string, value: number | boolean | string) =>
  (await mainLink.put(`/api/admin/settings/${encodeURIComponent(key)}`, { value })).data.data;

// ── Abonnenter (spec section 8 Membership: who is on which package, and its status) ──────────
export type AdminSubscriberStatus =
  'pending' | 'active' | 'past_due' | 'canceling' | 'canceled' | 'expired';

export type AdminSubscriber = {
  id: string;
  /** How it is paid: card (Stripe) or Vipps. */
  provider?: 'stripe' | 'vipps';
  user: { id: string; name: string; email: string } | null;
  plan: { id: string; name: string; type: 'private' | 'business' };
  priceNok: number | null;
  status: AdminSubscriberStatus;
  stripeMode: 'live' | 'test';
  autoRenew: boolean;
  startedAt: string;
  currentPeriodEnd: string | null;
  nextRenewalAt: string | null;
  cancellationEffectiveAt: string | null;
  paymentRecoveryStatus: 'none' | 'retrying' | 'recovered' | 'exhausted';
  gracePeriodEndsAt: string | null;
  pendingPlanChange: { planName: string; effectiveAt: string } | null;
};

export const fetchAdminSubscribers = async (query: {
  page: number;
  limit: number;
  status?: string;
  planId?: string;
  mode?: string;
  q?: string;
  provider?: string;
}): Promise<{
  data: {
    mode: string;
    provider?: 'stripe' | 'vipps';
    summary: Record<AdminSubscriberStatus, number>;
    plans: { id: string; name: string; type: string }[];
    subscribers: AdminSubscriber[];
  };
  pagination: Pagination;
}> => {
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
  for (const key of ['status', 'planId', 'mode', 'q', 'provider'] as const) {
    const value = query[key];
    if (value) params.set(key, value);
  }
  return (await mainLink.get(`/api/admin/subscribers?${params}`)).data;
};
