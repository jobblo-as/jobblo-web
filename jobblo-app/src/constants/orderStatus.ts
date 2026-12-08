/** Norwegian labels for Order.status (backend/models/Order.js). Never show the raw value. */
export const ORDER_STATUS_LABELS: Record<string, string> = {
  pending: 'Venter',
  accepted: 'Avtalt uten SafePay', // only direct hires use 'accepted' ("Velg uten SafePay")
  declined: 'Avslått',
  awaiting_payment: 'Venter på betaling',
  paid: 'Betalt',
  in_progress: 'Under arbeid',
  ready_for_review: 'Til godkjenning',
  completed: 'Fullført',
  disputed: 'Tvist',
  cancelled: 'Kansellert',
  // Not order statuses: `refunded` is a paymentStatus, `waiting_for_approval` a listing's.
};

export function orderStatusLabel(status?: string | null): string {
  return (status && ORDER_STATUS_LABELS[status]) || 'Under behandling';
}
