export type ServiceStatus =
  | 'open'
  | 'in_progress'
  | 'awaiting_payment'
  | 'waiting_for_approval'
  | 'completed'
  | 'cancelled'
  | 'closed'
  | string;

export interface SelectedWorkerSummary {
  _id: string;
  name: string;
  avatarUrl?: string;
}

export interface ApplicantOverviewOrder {
  _id: string;
  status: string;
  paymentStatus?: string;
  paymentMethod?: 'safepay' | 'direct';
  agreedPrice?: number;
}

export interface ApplicantOverviewLocation {
  city?: string;
  address?: string;
  country?: string;
}

export interface ApplicantOverviewService {
  _id: string;
  title: string;
  price?: number;
  status: ServiceStatus;
  location?: ApplicantOverviewLocation;
  applicantCount: number;
  applicantAvatars: string[];
  createdAt: string;
  updatedAt: string;
  lastActivity?: string;
  categories?: string[];
  fromDate?: string;
  toDate?: string;
  selectedWorker: SelectedWorkerSummary | null;
  order: ApplicantOverviewOrder | null;
}

export type MyApplicantsOverviewResponse = ApplicantOverviewService[];

export interface ApplicantDetailService {
  _id: string;
  title: string;
  price?: number;
  location?: ApplicantOverviewLocation;
  status: ServiceStatus;
  date?: string;
  duration?: { value?: number; unit?: string } | null;
  /** The owner's "Betal trygt med SafePay" choice when posting. */
  safePayPreferred?: boolean;
  /** A renovation project: awarded through its offers and signed contract, not from this list. */
  isRenovation?: boolean;
}

export interface ApplicantProfile {
  _id: string;
  name: string;
  avatarUrl?: string;
  verified?: boolean;
  skills: string[];
  locations: string[];
  rating: number;
  reviewCount: number;
  completedJobs: number;
  responseRate?: string | null;
}

export interface ApplicantApplication {
  _id: string;
  status: string;
  /** The applicant withdrew it themselves (status is then 'declined'). */
  withdrawnAt?: string | null;
  message: string;
  appliedAt: string;
  favorite?: boolean;
  archived?: boolean;
  /** "Jeg ønsker SafePay": the applicant asks to be paid through SafePay. */
  providerWantsSafePay?: boolean;
  applicant: ApplicantProfile;
}

export interface ActiveApplicantOrder {
  _id: string;
  status: string;
  /** 'direct': hired without SafePay ("Velg uten SafePay"); no checkout or payout. */
  paymentMethod?: 'safepay' | 'direct';
  /** A direct hire marked «betalt og ferdig» by the customer (ISO date); Jobblo moved no money. */
  directPaidAt?: string | null;
}

export interface ApplicantsDetailResponse {
  service: ApplicantDetailService;
  applicants: ApplicantApplication[];
  activeOrder: ActiveApplicantOrder | null;
}
