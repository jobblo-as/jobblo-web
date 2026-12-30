import apiClient from '../api/client';
import { getInstallId, newInstallId } from '../utils/installId';

export interface PublicCampaign {
  id: string;
  kind: 'promotion' | 'monthlyCompetition';
  name: string;
  bannerText: string;
  bannerCtaLabel: string;
  popupVersionA: string;
  popupVersionB: string;
  popupCtaLabel: string;
  popupDelayMs: number;
  popupOncePerVisitor: boolean;
  termsLabel: string;
}

export interface CampaignAssignment {
  variant: 'A' | 'B';
  token: string;
}

export async function getPublicCampaign(): Promise<{
  campaign: PublicCampaign | null;
  assignment?: CampaignAssignment;
}> {
  const visitorId = await getInstallId();
  if (!visitorId) throw new Error('Secure visitor ID is unavailable.');
  const response = await apiClient.get('/campaigns/public', { params: { visitorId } });
  return response.data.data;
}

export async function trackCampaignEvent(
  assignmentToken: string,
  eventType: 'impression' | 'click' | 'close',
  closeMethod?: 'button' | 'backdrop' | 'escape'
) {
  const eventId = newInstallId();
  if (!eventId) throw new Error('Secure campaign event ID is unavailable.');
  await apiClient.post('/campaigns/events', {
    eventId,
    assignmentToken,
    eventType,
    ...(closeMethod ? { closeMethod } : {}),
  });
}
