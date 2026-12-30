import apiClient, { apiBaseUrl } from '../api/client';
import { projectQueryParams } from '../utils/renovationProjectParams';

/** Renovation project marketplace, offers and contracts. */

export type Scope = 'surface' | 'full';
export type Quality = 'budget' | 'standard' | 'good' | 'premium';
export type AreaKey = 'bathroom' | 'kitchen' | 'rooms' | 'hallway' | 'windows' | 'exterior';

export type Catalogue = {
  areas: { key: AreaKey; label: string; surface: string; full: string }[];
  qualities: { key: Quality; label: string }[];
  scopes: { key: Scope; label: string }[];
  homeTypes: { key: string; label: string }[];
};

export async function getRenovationCatalogue(): Promise<Catalogue> {
  return (await apiClient.get<Catalogue>('/renovation/catalogue')).data;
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
