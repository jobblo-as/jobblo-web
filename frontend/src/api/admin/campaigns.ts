import mainLink from '../mainURLs';
import type { ApiResponse } from '../../types/admin';

export interface Campaign {
  _id: string;
  kind: 'promotion' | 'monthlyCompetition';
  competitionMonth: string | null;
  rulesApproved: boolean;
  popupOncePerVisitor: boolean;
  name: string;
  enabled: boolean;
  startDate: string;
  endDate: string;
  bannerText: string;
  bannerCtaLabel: string;
  bannerCtaUrl: string;
  popupVersionA: string;
  popupVersionB: string;
  popupCtaLabel: string;
  popupCtaUrl: string;
  popupDelayMs: number;
  popupCooldownMs: number;
  termsLabel: string;
  termsUrl: string;
  disclaimer: string;
}

export interface CampaignDefaults {
  defaults: Omit<Campaign, '_id'>;
  monthlyCompetition: Omit<Campaign, '_id'>;
}

interface CampaignAnalytics {
  total: { impressions: number; clicks: number; closes: number; ctr: number };
  variants: Record<'A' | 'B', { impressions: number; clicks: number; closes: number; ctr: number }>;
}

export interface CompetitionEntry {
  userId: string;
  name: string | null;
  email: string | null;
  jobCount: number;
  activeJobCount: number;
  bankIdVerified: boolean;
  eligible: boolean;
  exclusionReason: 'poster_unavailable' | 'no_active_job' | 'bankid_required' | null;
  firstJobAt: string;
}

export interface CompetitionWinner {
  userId: { _id: string; name: string; email: string } | null;
  serviceId: { _id: string; title: string } | null;
}

export interface CompetitionDraw {
  drawnBy: { _id: string; name: string; email: string } | null;
  drawnAt: string;
  entryCount: number;
  eligibleCount: number;
  prizeNok: number;
  candidateHash: string;
  winners: CompetitionWinner[];
}

export interface CompetitionEntriesPage {
  month: string;
  campaign: { _id: string; enabled: boolean; rulesApproved: boolean; canDraw: boolean };
  entries: CompetitionEntry[];
  total: number;
  eligibleCount: number;
  filteredTotal: number;
  page: number;
  limit: number;
  draw: CompetitionDraw | null;
}

export type CompetitionEntryStatus = 'all' | 'eligible' | 'ineligible';

export const fetchCampaigns = async (): Promise<Campaign[]> => {
  const response =
    await mainLink.get<ApiResponse<{ campaigns: Campaign[] }>>('/api/admin/campaigns');
  return response.data.data.campaigns;
};

export const fetchCampaignDefaults = async (): Promise<CampaignDefaults> => {
  const response = await mainLink.get<ApiResponse<CampaignDefaults>>(
    '/api/admin/campaigns/defaults'
  );
  return response.data.data;
};

export const createCampaign = async (payload: Omit<Campaign, '_id'>): Promise<Campaign> => {
  const response = await mainLink.post<ApiResponse<{ campaign: Campaign }>>(
    '/api/admin/campaigns',
    payload
  );
  return response.data.data.campaign;
};

export const updateCampaign = async (campaign: Campaign): Promise<Campaign> => {
  const response = await mainLink.put<ApiResponse<{ campaign: Campaign }>>(
    `/api/admin/campaigns/${campaign._id}`,
    campaign
  );
  return response.data.data.campaign;
};

export const deleteCampaign = async (id: string): Promise<void> => {
  await mainLink.delete(`/api/admin/campaigns/${id}`);
};

export const fetchCampaignAnalytics = async (id: string): Promise<CampaignAnalytics> => {
  const response = await mainLink.get<ApiResponse<{ analytics: CampaignAnalytics }>>(
    `/api/admin/campaigns/${id}/analytics`
  );
  return response.data.data.analytics;
};

export const fetchCompetitionEntries = async (
  month: string,
  page: number,
  search: string,
  status: CompetitionEntryStatus
): Promise<CompetitionEntriesPage> => {
  const response = await mainLink.get<ApiResponse<CompetitionEntriesPage>>(
    `/api/admin/competitions/${month}/entries`,
    { params: { page, limit: 25, search, status } }
  );
  return response.data.data;
};

export const drawMonthlyCompetition = async (month: string): Promise<CompetitionDraw> => {
  const response = await mainLink.post<ApiResponse<{ draw: CompetitionDraw }>>(
    `/api/admin/competitions/${month}/draw`
  );
  return response.data.data.draw;
};
