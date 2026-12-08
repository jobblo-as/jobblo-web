import mainLink from '../mainURLs';

/** A Stripe payment incident waiting for an admin (backend StripePaymentIncident). */
export interface StripeIncident {
  _id: string;
  kind: 'charge_dispute' | 'charge_refund' | 'refund' | 'duplicate_payment' | 'unmatched';
  status: string;
  eventType: string;
  livemode: boolean;
  stripeDisputeId?: string;
  disputeStatus?: string;
  paymentIntentId?: string;
  amount?: number; // øre, as Stripe sends it
  currency?: string;
  reason?: string;
  createdAt: string;
  orderId?: { _id: string; status: string; paymentStatus: string; agreedPrice?: number } | null;
}

/** GET /api/admin/stripe/payment-incidents — the ones still in manual review. */
export const fetchStripeIncidents = async (): Promise<StripeIncident[]> => {
  const res = await mainLink.get<{ items: StripeIncident[] }>(
    '/api/admin/stripe/payment-incidents',
    { params: { limit: 100 } }
  );
  return res.data.items;
};

export type StripeIncidentAction =
  | { action: 'refund-duplicate' }
  | { action: 'mark-reviewed'; note: string }
  | { action: 'close-lost-chargeback'; reason: string }
  | { action: 'reverse-chargeback-transfer'; reason: string; amountMinor: number };

export const runStripeIncidentAction = async (id: string, body: StripeIncidentAction) => {
  const { action, ...payload } = body;
  const res = await mainLink.post<{ status?: string; message?: string }>(
    `/api/admin/stripe/payment-incidents/${id}/${action}`,
    payload
  );
  return res.data;
};

/** The chargeback documentation pack (contract, payment, timeline, chat, photos) as a PDF download. */
export const downloadStripeIncidentEvidence = async (id: string) => {
  const res = await mainLink.get(`/api/admin/stripe/payment-incidents/${id}/evidence`, {
    responseType: 'blob',
  });
  const url = URL.createObjectURL(res.data as Blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `jobblo-chargeback-${id}.pdf`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};
