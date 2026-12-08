import apiClient, { apiBaseUrl } from '../api/client';
import type { CreateJobImage } from './createJob.service';
import { projectQueryParams } from '../utils/renovationProjectParams';

/**
 * Renovation planner ("Oppussingskalkulator"), backend routes/renovation.js and
 * POST /api/ai/renovation-facts. Same types as the web (frontend features/renovation).
 */

export type Scope = 'surface' | 'full';
export type Quality = 'budget' | 'standard' | 'good' | 'premium';
export type AreaKey = 'bathroom' | 'kitchen' | 'rooms' | 'hallway' | 'windows' | 'exterior';

export type Catalogue = {
  areas: { key: AreaKey; label: string; surface: string; full: string }[];
  qualities: { key: Quality; label: string }[];
  scopes: { key: Scope; label: string }[];
  homeTypes: { key: string; label: string }[];
  defaults: { sizeM2: number; rooms: number; bathrooms: number };
  disclaimer: string;
  /** The server may read a FINN listing (off until FINN allows it). */
  finnFetch?: boolean;
};

export type HomeFacts = {
  sizeM2: number | null;
  rooms: number | null;
  bathrooms: number | null;
  yearBuilt: number | null;
  homeType: string | null;
  standardNotes: { area: AreaKey; text: string }[];
  outdatedAreas: AreaKey[];
  /** One per uploaded photo, in order: the area it shows, or null (whole home / unsure). */
  photoAreas: (AreaKey | null)[];
};

export type PlanArea = { key: AreaKey; scope: Scope; quality?: Quality };

export type PlanRequest = {
  facts: { sizeM2?: number; rooms?: number; bathrooms?: number };
  quality: Quality;
  areas: PlanArea[];
  budget?: number;
};

type Range = { low: number; high: number };

export type EstimateLine = Range & {
  key: AreaKey;
  label: string;
  scope: Scope;
  quality: Quality;
  quantity: number;
  unit: string;
  includes: string;
  labour: Range;
  materials: Range;
  weeks: [number, number];
  certified: string[];
  quote: boolean;
};

export type Estimate = {
  facts: { sizeM2: number; rooms: number; bathrooms: number };
  quality: Quality;
  areas: EstimateLine[];
  total: Range & { labour: Range; materials: Range; weeks: [number, number] };
  budget: null | {
    amount: number;
    status: 'within' | 'borderline' | 'over';
    overBy: number;
    suggestions: {
      key: AreaKey;
      change: { scope?: Scope; quality?: Quality };
      saving: number;
      text: string;
    }[];
  };
  disclaimer: string;
};

/** What a saved plan stores: the request plus title, year, notes and FINN code. */
/** The plan a job draft carries to the "Oppussing" page (GET /api/renovation/projects). */
export type ProjectPlan = { plan: PlanRequest; yearBuilt?: number; homeType?: string };

export type SavedPlanBody = PlanRequest & {
  title: string;
  facts: PlanRequest['facts'] & { yearBuilt?: number; homeType?: string };
  notes: HomeFacts['standardNotes'];
  finnCode?: string;
};

export type SavedPlan = {
  _id?: string;
  shareId?: string | null;
  title: string;
  plan: {
    facts: { sizeM2: number; rooms: number; bathrooms: number };
    quality: Quality;
    areas: { key: AreaKey; scope: Scope; quality: Quality }[];
    budget?: number;
  };
  yearBuilt: number | null;
  homeType: string | null;
  notes: HomeFacts['standardNotes'];
  finnCode: string | null;
  updatedAt: string;
  /** Recomputed at today's rates; null if the plan has an area the config no longer has. */
  estimate: Estimate | null;
};

export type SavedPlanSummary = {
  _id: string;
  title: string;
  updatedAt: string;
  shareId: string | null;
  total: { low: number; high: number } | null;
};

export async function getRenovationCatalogue(): Promise<Catalogue> {
  return (await apiClient.get<Catalogue>('/renovation/catalogue')).data;
}

export async function postRenovationEstimate(plan: PlanRequest): Promise<Estimate> {
  return (await apiClient.post<Estimate>('/renovation/estimate', plan)).data;
}

/** The text of one FINN listing (a FINN link or code), for the AI to read like pasted text. */
export async function fetchFinnListing(
  finn: string
): Promise<{ finnCode: string; title: string; text: string }> {
  return (await apiClient.post('/renovation/finn', { finn })).data;
}

export type FactsInput = {
  text: string;
  prospectus?: CreateJobImage | null;
  images?: CreateJobImage[];
};

/**
 * AI: facts from the listing text, the prospectus PDF and/or up to 5 photos (signed in only).
 * Files go as multipart, text alone as JSON.
 */
export async function postRenovationFacts({
  text,
  prospectus,
  images = [],
}: FactsInput): Promise<HomeFacts> {
  if (!prospectus && images.length === 0)
    return (await apiClient.post<{ facts: HomeFacts }>('/ai/renovation-facts', { text })).data
      .facts;
  const form = new FormData();
  if (text) form.append('text', text);
  if (prospectus) form.append('prospectus', prospectus as unknown as Blob);
  images.forEach((photo) => form.append('images', photo as unknown as Blob));
  const { data } = await apiClient.post<{ facts: HomeFacts }>('/ai/renovation-facts', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    // A prospectus and photos take the AI a while to read.
    timeout: 120_000,
  });
  return data.facts;
}

const planPath = (id: string) => `/renovation/plans/${encodeURIComponent(id)}`;

export async function listRenovationPlans(): Promise<SavedPlanSummary[]> {
  return (await apiClient.get<{ plans: SavedPlanSummary[] }>('/renovation/plans')).data.plans;
}

export async function getRenovationPlan(id: string): Promise<SavedPlan> {
  return (await apiClient.get<{ plan: SavedPlan }>(planPath(id))).data.plan;
}

/** Creates when `id` is null. */
export async function saveRenovationPlan(
  id: string | null,
  body: SavedPlanBody
): Promise<SavedPlan> {
  const response = id
    ? await apiClient.put<{ plan: SavedPlan }>(planPath(id), body)
    : await apiClient.post<{ plan: SavedPlan }>('/renovation/plans', body);
  return response.data.plan;
}

export async function deleteRenovationPlan(id: string): Promise<void> {
  await apiClient.delete(planPath(id));
}

export async function shareRenovationPlan(id: string): Promise<string> {
  return (await apiClient.post<{ shareId: string }>(`${planPath(id)}/share`)).data.shareId;
}

export async function unshareRenovationPlan(id: string): Promise<void> {
  await apiClient.delete(`${planPath(id)}/share`);
}

/**
 * Shown with every offer and before signing (renovation PDF section 11). The wording is to be
 * checked by a lawyer before launch. Same text as the web.
 */
export const AGREEMENT_NOTICE =
  'Avtalen inngås direkte mellom oppdragsgiver og oppdragstaker. Jobblo er ikke part i avtalen og har ikke ansvar for utførelsen av arbeidet. Jobblo formidler kontakt mellom partene og tilbyr verktøy for avtale og betaling.';

export type ProjectOffer = {
  _id: string;
  status: 'pending' | 'accepted' | 'declined';
  createdAt: string;
  message: string | null;
  offer: {
    price: number;
    /** Missing on offers sent before the choice existed: those were quoted with VAT. */
    vatIncluded?: boolean;
    includes: string;
    startDate: string;
    durationDays: number;
    validUntil: string;
  };
  expired: boolean;
  business: { _id: string | null; name: string; avatarUrl: string | null };
  chatId: string | null;
};

export type ProjectOffers = {
  project: {
    _id: string;
    title: string;
    budget: number | null;
    estimate: { low: number; high: number; weeks: [number, number] } | null;
    taken: boolean;
  };
  acceptedRequestId: string | null;
  offers: ProjectOffer[];
};

/** "inkl. mva." or "eks. mva." after a price; a missing value is the old default, with VAT. */
export const vatLabel = (vatIncluded?: boolean) =>
  vatIncluded === false ? 'eks. mva.' : 'inkl. mva.';

/** The customer's offers on one renovation project, side by side (owner only). */
export async function getProjectOffers(projectId: string): Promise<ProjectOffers> {
  return (
    await apiClient.get<ProjectOffers>(
      `/renovation/projects/${encodeURIComponent(projectId)}/offers`
    )
  ).data;
}

/** The customer accepts one offer: the project is taken and the other businesses are told. */
export async function acceptProjectOffer(
  requestId: string
): Promise<{ requestId: string; chatId: string; declined: number }> {
  return (await apiClient.post(`/renovation/offers/${encodeURIComponent(requestId)}/accept`)).data;
}

type ContractParty = { name: string; email: string; phone: string };
export type ContractSignature = {
  signedAt: string;
  name: string;
  method: 'bankid' | 'bankid_verified' | 'in_app';
  verifiedName: string | null;
  /** The customer asked for work to start inside the withdrawal period. */
  earlyStartRequested?: boolean;
} | null;

/** The contract from an accepted offer (renovation PDF section 11); same shape as the web. */
export type RenovationContract = {
  _id: string;
  serviceId: string;
  requestId: string;
  customerId: string;
  businessId: string;
  status: 'draft' | 'signed' | 'cancelled';
  version: number;
  terms: {
    title: string;
    address: { street: string; postalCode: string; city: string };
    customer: ContractParty;
    business: ContractParty & { companyName: string; orgNumber?: string };
    work: {
      includes: string;
      areas: { label: string; scope: string; quality: string }[];
      home: {
        sizeM2: number;
        rooms: number;
        bathrooms: number;
        yearBuilt: number | null;
        homeType: string | null;
      };
    };
    price: number;
    vatIncluded?: boolean;
    /** What the customer pays: `price` plus 25 % VAT when it is "eks. mva." (older servers omit it). */
    payable?: number;
    paymentTerms: 'safepay' | 'direct';
    startDate: string;
    endDate: string;
    /** Scope, price, payment, time, changes, delay, handover, defects, cancellation, … */
    clauses: { key: string; title: string; paragraphs: string[] }[];
    notice: string;
  };
  signatures: { customer: ContractSignature; business: ContractSignature };
  signedAt: string | null;
  /** The hire made from the signed contract (SafePay or direct); null until the customer starts it. */
  order?: { _id: string; status: string; paymentMethod: 'safepay' | 'direct' } | null;
  /** Set when the contract was cancelled (status 'cancelled'). */
  cancellation?: {
    at: string;
    by: 'customer' | 'admin';
    reason: 'withdrawal' | 'cancellation' | 'admin';
    note: string | null;
  } | null;
  /** Which way out the customer has right now (withdrawal = angrerett, 14 days). */
  canCancel?: { withdrawal: boolean; cancellation: boolean };
  documentHash: string | null;
  role: 'customer' | 'business' | null;
  editable: boolean;
  /** Work starts inside the 14-day withdrawal period: the customer must ask for that to sign. */
  earlyStartNeeded: boolean;
  /** Signing with BankID (Idura Signatures), when the server has it on. */
  bankid: {
    enabled: boolean;
    status:
      'creating' | 'open' | 'closing' | 'closed' | 'rejected' | 'expired' | 'cancelled' | null;
    signedPdf: boolean;
  };
};

const contractPath = (projectId: string) =>
  `/renovation/projects/${encodeURIComponent(projectId)}/contract`;

export async function getRenovationContract(projectId: string): Promise<RenovationContract> {
  return (await apiClient.get(contractPath(projectId))).data.contract;
}

export async function updateRenovationContract(
  projectId: string,
  changes: { paymentTerms?: 'safepay' | 'direct'; startDate?: string; endDate?: string }
): Promise<RenovationContract> {
  return (await apiClient.patch(contractPath(projectId), changes)).data.contract;
}

/** Signs the version the user read; the server refuses it if the terms changed since. */
export async function signRenovationContract(
  projectId: string,
  version: number,
  earlyStart?: boolean
): Promise<RenovationContract> {
  return (
    await apiClient.post(`${contractPath(projectId)}/sign`, { version, accept: true, earlyStart })
  ).data.contract;
}

/**
 * A 5-minute link to the contract PDF that opens in the browser without a login (the app has no
 * file system or sharing package to save it).
 */
/** This party's BankID signing link at Idura (the signature order is made on first use). */
export async function startBankidSigning(
  projectId: string,
  version: number,
  earlyStart?: boolean
): Promise<string> {
  return (
    await apiClient.post(`${contractPath(projectId)}/bankid`, {
      version,
      accept: true,
      earlyStart,
    })
  ).data.href;
}

/** Reads the BankID order again, after the signer comes back from Idura. */
export async function refreshBankidSigning(projectId: string): Promise<RenovationContract> {
  return (await apiClient.post(`${contractPath(projectId)}/bankid/refresh`)).data.contract;
}

/** The customer stops BankID signing before anyone signed, to change the terms. */
export async function cancelBankidSigning(projectId: string): Promise<RenovationContract> {
  return (await apiClient.post(`${contractPath(projectId)}/bankid/cancel`)).data.contract;
}

/** The customer withdraws (angrerett) or cancels before an order exists. */
export async function cancelRenovationContract(
  projectId: string,
  body: { reason: 'withdrawal' | 'cancellation'; note?: string }
): Promise<RenovationContract> {
  return (await apiClient.post(`${contractPath(projectId)}/cancel`, body)).data.contract;
}

export async function contractPdfUrl(projectId: string): Promise<string> {
  const { path } = (await apiClient.post(`${contractPath(projectId)}/pdf-link`)).data as {
    path: string;
  };
  return `${apiBaseUrl.replace(/\/api$/, '')}${path}`;
}

/** One card on "Oppussingsprosjekter" (GET /api/renovation/projects); same shape as the web. */
export type RenovationProject = {
  _id: string;
  title: string;
  status: string;
  createdAt: string;
  images: string[];
  place: { city: string | null; countyCode: string | null; municipalityCode: string | null };
  home: {
    sizeM2: number;
    rooms: number;
    bathrooms: number;
    yearBuilt: number | null;
    homeType: string | null;
  };
  quality: Quality;
  budget: number | null;
  areas: {
    key: AreaKey;
    label: string | null;
    scope: Scope;
    quality: Quality;
    low: number | null;
    high: number | null;
  }[];
  /** Jobblo's estimate at today's rates; null when the config no longer fits the plan. */
  estimate: { low: number; high: number; weeks: [number, number] } | null;
  /** The customer accepted an offer: no more offers. */
  taken: boolean;
  /** Only on the owner's own cards: offers sent and not withdrawn. */
  offers?: number;
};

export type ProjectFilters = {
  /** Two-digit fylke code; '' = the whole country. */
  county: string;
  area: AreaKey | '';
  quality: Quality | '';
  budgetMin: string;
  budgetMax: string;
  mine: boolean;
};

export type ProjectPage = {
  /** 'all': a business with an active plan (or an admin); 'own': only the user's projects. */
  access: 'all' | 'own';
  projects: RenovationProject[];
  page: number;
  limit: number;
  total: number;
};

export async function listRenovationProjects(
  filters: ProjectFilters,
  page: number
): Promise<ProjectPage> {
  const params = projectQueryParams(filters, page);
  return (await apiClient.get<ProjectPage>('/renovation/projects', { params })).data;
}
