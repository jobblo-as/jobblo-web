import mainLink from '../../api/mainURLs';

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

export const getRenovationCatalogue = async (): Promise<Catalogue> =>
  (await mainLink.get('/api/renovation/catalogue')).data;

/** A card on the "Oppussing" page: the area and home facts, never the street address. */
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
  /** Jobblo's estimate at today's rates; null when project pricing is unavailable. */
  estimate: { low: number; high: number; weeks: [number, number] } | null;
  /** The customer accepted an offer: no more offers. */
  taken: boolean;
  /** Only on the owner's own cards: offers sent and not withdrawn. */
  offers?: number;
};

/**
 * Shown with every offer and before signing (renovation PDF section 11). The wording is to be
 * checked by a lawyer before launch.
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
  project: RenovationProject;
  acceptedRequestId: string | null;
  offers: ProjectOffer[];
};

/** "inkl. mva." or "eks. mva." after a price; a missing value is the old default, with VAT. */
export const vatLabel = (vatIncluded?: boolean) =>
  vatIncluded === false ? 'eks. mva.' : 'inkl. mva.';

/** The price with 25 % VAT (what the customer pays); a price quoted with VAT stays as it is. */
export const withVat = (price: number, vatIncluded?: boolean) =>
  vatIncluded === false ? Math.round(price * 1.25) : price;

/** The customer's offers side by side (owner only). */
export const getProjectOffers = async (projectId: string): Promise<ProjectOffers> =>
  (await mainLink.get(`/api/renovation/projects/${encodeURIComponent(projectId)}/offers`)).data;

export const acceptProjectOffer = async (
  requestId: string
): Promise<{ requestId: string; chatId: string; declined: number }> =>
  (await mainLink.post(`/api/renovation/offers/${encodeURIComponent(requestId)}/accept`)).data;

export type ProjectFilters = {
  county: string;
  area: AreaKey | '';
  quality: Quality | '';
  budgetMin: string;
  budgetMax: string;
  mine: boolean;
  page: number;
};

export type ProjectPage = {
  /** 'all': a business with an active plan (or an admin); 'own': only the user's projects. */
  access: 'all' | 'own';
  projects: RenovationProject[];
  page: number;
  limit: number;
  total: number;
};

export const listRenovationProjects = async (filters: ProjectFilters): Promise<ProjectPage> => {
  const params: Record<string, string> = { page: String(filters.page) };
  for (const key of ['county', 'area', 'quality', 'budgetMin', 'budgetMax'] as const)
    if (filters[key]) params[key] = filters[key];
  if (filters.mine) params.mine = '1';
  return (await mainLink.get('/api/renovation/projects', { params })).data;
};

type ContractParty = { name: string; email: string; phone: string };
type ContractSignature = {
  signedAt: string;
  name: string;
  method: 'bankid' | 'bankid_verified' | 'in_app';
  verifiedName: string | null;
  /** The customer asked for work to start inside the withdrawal period. */
  earlyStartRequested?: boolean;
} | null;

/** The contract from an accepted offer (renovation PDF section 11). */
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
    /** What the customer pays: the price with 25 % VAT when it was quoted without. */
    payable: number;
    paymentTerms: 'safepay' | 'direct';
    startDate: string;
    endDate: string;
    /** Scope, price, payment, time, changes, delay, handover, defects, cancellation, … */
    clauses: { key: string; title: string; paragraphs: string[] }[];
    notice: string;
  };
  signatures: { customer: ContractSignature; business: ContractSignature };
  signedAt: string | null;
  documentHash: string | null;
  role: 'customer' | 'business' | null;
  /** The customer, before anyone signed: payment terms and dates can change. */
  editable: boolean;
  /** Work starts inside the 14-day withdrawal period: the customer must ask for that to sign. */
  earlyStartNeeded: boolean;
  /** Signing with BankID (Idura Signatures), when the server has it on. */
  bankid: {
    enabled: boolean;
    status:
      'creating' | 'open' | 'closing' | 'closed' | 'rejected' | 'expired' | 'cancelled' | null;
    /** Both signed with BankID: the download is Idura's signed PDF. */
    signedPdf: boolean;
  };
  /** The latest order on the project that is not cancelled (after the award), or null. */
  order: { _id: string; status: string; paymentMethod: 'safepay' | 'direct' } | null;
  /** Set when the contract was cancelled (status 'cancelled'). */
  cancellation: {
    at: string;
    by: 'customer' | 'admin';
    reason: CancelReason | 'admin';
    note: string | null;
  } | null;
  /** What the customer may do now: withdraw (angrerett) and/or cancel (avbestilling). */
  canCancel?: { withdrawal: boolean; cancellation: boolean };
};

/** "withdrawal": the 14-day angrerett; "cancellation": avbestilling. */
export type CancelReason = 'withdrawal' | 'cancellation';

export type ContractChanges = {
  paymentTerms?: 'safepay' | 'direct';
  startDate?: string;
  endDate?: string;
};

const contractPath = (projectId: string) =>
  `/api/renovation/projects/${encodeURIComponent(projectId)}/contract`;

export const getRenovationContract = async (projectId: string): Promise<RenovationContract> =>
  (await mainLink.get(contractPath(projectId))).data.contract;

export const updateRenovationContract = async ({
  projectId,
  changes,
}: {
  projectId: string;
  changes: ContractChanges;
}): Promise<RenovationContract> =>
  (await mainLink.patch(contractPath(projectId), changes)).data.contract;

/** Signs the version the user read; the server refuses it if the terms changed since. */
export const signRenovationContract = async ({
  projectId,
  version,
  earlyStart,
}: {
  projectId: string;
  version: number;
  earlyStart?: boolean;
}): Promise<RenovationContract> =>
  (await mainLink.post(`${contractPath(projectId)}/sign`, { version, accept: true, earlyStart }))
    .data.contract;

/** This party's BankID signing link (the signature order is made on first use). */
export const startBankidSigning = async ({
  projectId,
  version,
  earlyStart,
}: {
  projectId: string;
  version: number;
  earlyStart?: boolean;
}): Promise<string> =>
  (await mainLink.post(`${contractPath(projectId)}/bankid`, { version, accept: true, earlyStart }))
    .data.href;

/** Reads the BankID order again (after signing, back on the page). */
export const refreshBankidSigning = async (projectId: string): Promise<RenovationContract> =>
  (await mainLink.post(`${contractPath(projectId)}/bankid/refresh`)).data.contract;

/** The customer stops BankID signing before anyone signed, to change the terms. */
export const cancelBankidSigning = async (projectId: string): Promise<RenovationContract> =>
  (await mainLink.post(`${contractPath(projectId)}/bankid/cancel`)).data.contract;

/** The customer withdraws from or cancels the contract; the server refuses it once an order exists. */
export const cancelRenovationContract = async ({
  projectId,
  reason,
  note,
}: {
  projectId: string;
  reason: CancelReason;
  note?: string;
}): Promise<RenovationContract> =>
  (await mainLink.post(`${contractPath(projectId)}/cancel`, { reason, ...(note && { note }) })).data
    .contract;

/** The contract as a PDF (with the user's token), saved by the browser. */
export const downloadRenovationContractPdf = async (projectId: string) => {
  const res = await mainLink.get(`${contractPath(projectId)}/pdf`, { responseType: 'blob' });
  const url = URL.createObjectURL(res.data as Blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'jobblo-avtale.pdf';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};
