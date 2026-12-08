import mainLink from '../mainURLs';
import type { ApiResponse } from '../../types/admin';

/**
 * Super admin: the renovation flow (backend controllers/admin/renovationAdminController). Read
 * only, except cancelling a contract and stopping an open BankID signing, each with a reason.
 */

export type RenovationStage =
  | 'posted'
  | 'offers'
  | 'accepted'
  | 'contract_signed'
  | 'payment'
  | 'in_progress'
  | 'completed'
  | 'cancelled';

/** Each stage in Norwegian, in flow order (the dashboard shows them as steps). */
export const STAGE_LABELS: Record<RenovationStage, string> = {
  posted: 'Lagt ut',
  offers: 'Tilbud mottatt',
  accepted: 'Tilbud godtatt',
  contract_signed: 'Avtale signert',
  payment: 'Venter på betaling',
  in_progress: 'Pågår',
  completed: 'Fullført',
  cancelled: 'Avsluttet',
};

type Person = { _id: string; name: string; email: string } | null;

export interface RenovationSummary {
  plans: number;
  projects: number;
  open: number;
  taken: number;
  offers: number;
  acceptedOffers: number;
  contractsDraft: number;
  contractsSigned: number;
  signedWithBankid: number;
  bankidOpen: number;
  safepayOrders: number;
}

export interface AdminRenovationProject {
  _id: string;
  title: string;
  status: string;
  createdAt: string;
  image: string | null;
  city: string | null;
  owner: Person;
  budget: number | null;
  estimate: { low: number; high: number } | null;
  offers: { total: number; live: number };
  contract: {
    status: 'draft' | 'signed';
    bankid: string | null;
    paymentTerms: 'safepay' | 'direct' | null;
    price: number | null;
    signedBy: ('customer' | 'business')[];
  } | null;
  order: { _id: string; status: string; agreedPrice: number } | null;
  stage: RenovationStage;
}

type Signature = {
  signedAt: string;
  name: string;
  method: 'bankid' | 'bankid_verified' | 'in_app';
  verifiedName?: string;
  ip?: string;
  userAgent?: string;
  termsHash?: string;
  earlyStartRequested?: boolean;
};

export interface AdminRenovationDetail {
  project: {
    _id: string;
    title: string;
    status: string;
    createdAt: string;
    images: string[];
    owner: Person & { phone: string | null };
    address: { street: string; postalCode: string; city: string };
    plan: {
      facts: { sizeM2: number; rooms: number; bathrooms: number };
      quality: string;
      areas: { key: string; scope: string; quality: string }[];
      budget?: number;
    };
    yearBuilt: number | null;
    homeType: string | null;
    estimate: {
      low: number;
      high: number;
      areas: { label: string; scope: string; quality: string; low: number; high: number }[];
    } | null;
    acceptedAt: string | null;
  };
  stage: RenovationStage;
  stages: RenovationStage[];
  offers: {
    _id: string;
    business: Person & { companyName: string | null };
    status: 'pending' | 'accepted' | 'declined' | 'withdrawn';
    offer: {
      price: number;
      vatIncluded?: boolean;
      includes: string;
      startDate: string;
      durationDays: number;
      validUntil: string;
    };
    expired: boolean;
    message: string | null;
    createdAt: string;
    accepted: boolean;
  }[];
  contract: {
    _id: string;
    status: 'draft' | 'signed' | 'cancelled';
    version: number;
    createdAt: string;
    signedAt: string | null;
    documentHash: string | null;
    terms: {
      price: number;
      vatIncluded?: boolean;
      paymentTerms: 'safepay' | 'direct';
      startDate: string;
      endDate: string;
      clauses: { key: string; title: string; paragraphs: string[] }[];
    };
    signatures: { customer?: Signature; business?: Signature };
    bankid: {
      status: string;
      orderId: string | null;
      version: number | null;
      startedAt: string | null;
      earlyStartRequested: boolean;
      signedPdfSha256: string | null;
    } | null;
    cancellation?: {
      at: string;
      by: 'customer' | 'admin';
      reason: 'withdrawal' | 'cancellation' | 'admin';
      note: string | null;
    } | null;
  } | null;
  orders: {
    _id: string;
    status: string;
    paymentStatus?: string;
    agreedPrice: number;
    createdAt: string;
  }[];
  events: { at: string; kind: string; text: string }[];
}

export const fetchRenovationSummary = async () =>
  (await mainLink.get<ApiResponse<RenovationSummary>>('/api/admin/renovation/summary')).data.data;

export const fetchRenovationProjects = async (q: {
  page: number;
  stage?: string;
  q?: string;
  taken?: string;
}) => {
  const params: Record<string, string> = { page: String(q.page), limit: '20' };
  if (q.stage) params.stage = q.stage;
  if (q.q) params.q = q.q;
  if (q.taken) params.taken = q.taken;
  const res = await mainLink.get<ApiResponse<{ projects: AdminRenovationProject[] }>>(
    '/api/admin/renovation/projects',
    { params }
  );
  return { projects: res.data.data.projects, pagination: res.data.pagination };
};

export const fetchRenovationProject = async (id: string) =>
  (
    await mainLink.get<ApiResponse<AdminRenovationDetail>>(
      `/api/admin/renovation/projects/${encodeURIComponent(id)}`
    )
  ).data.data;

const adminProjectPath = (id: string) => `/api/admin/renovation/projects/${encodeURIComponent(id)}`;

/** Cancels the project's contract (draft or signed, no order yet); `note` is 5..500 chars. */
export const cancelAdminRenovationContract = async (id: string, note: string) =>
  (await mainLink.post<ApiResponse<unknown>>(`${adminProjectPath(id)}/contract/cancel`, { note }))
    .data;

/** Stops an open BankID signing order; `note` is 5..500 chars. */
export const cancelAdminRenovationBankid = async (id: string, note: string) =>
  (await mainLink.post<ApiResponse<unknown>>(`${adminProjectPath(id)}/bankid/cancel`, { note }))
    .data;

/** The contract PDF (an admin may read any contract): Idura's signed PDF once signed with BankID. */
export const downloadAdminContractPdf = async (projectId: string) => {
  const res = await mainLink.get(
    `/api/renovation/projects/${encodeURIComponent(projectId)}/contract/pdf`,
    { responseType: 'blob' }
  );
  const url = URL.createObjectURL(res.data as Blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `jobblo-avtale-${projectId}.pdf`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};
