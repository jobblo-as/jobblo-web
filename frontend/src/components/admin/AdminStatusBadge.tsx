import { cn } from '@/lib/utils';
import { StatusBadge } from '../developer/kit';

type StatusVariant =
  | 'active'
  | 'inactive'
  | 'verified'
  | 'pending'
  | 'completed'
  | 'cancelled'
  | 'paid'
  | 'unpaid'
  | 'refunded'
  | 'succeeded'
  | 'failed'
  | 'open'
  | 'closed'
  | 'in_progress'
  | 'ready_for_review'
  | 'waiting_for_approval'
  | 'disputed'
  | 'superAdmin'
  | 'developer'
  | 'provider'
  | 'company'
  | 'user'
  | string;

/** Tones of the Developer Console's StatusBadge (components/developer/kit.tsx). */
const toneMap: Record<string, 'neutral' | 'success' | 'warning' | 'danger' | 'info'> = {
  past_due: 'danger',
  canceling: 'warning',
  deleted: 'danger',
  active: 'success',
  verified: 'success',
  completed: 'info',
  ready_for_review: 'info',
  waiting_for_approval: 'info',
  paid: 'success',
  succeeded: 'success',
  open: 'info',
  in_progress: 'warning',
  under_review: 'warning',
  disputed: 'danger',
  resolved: 'success',
  dismissed: 'danger',
  pending: 'warning',
  processing: 'warning',
  awaiting_payment: 'warning',
  inactive: 'neutral',
  deactivated: 'neutral',
  expired: 'neutral',
  draft: 'neutral',
  waiting_for_customer: 'warning',
  waiting_for_provider: 'warning',
  evidence_submitted: 'info',
  released: 'success',
  transferred: 'success',
  payment_received: 'success',
  refund_pending: 'warning',
  refund_failed: 'danger',
  automatically_cancelled: 'neutral',
  waiting_connect: 'warning',
  requested: 'info',
  agreed: 'info',
  contracted: 'info',
  restricted: 'danger',
  released_internal: 'info',
  started: 'warning',
  enabled: 'success',
  pending_verification: 'warning',
  action_required: 'danger',
  waiting_for_reporter: 'warning',
  waiting_for_reported_user: 'warning',
  consumed: 'success',
  refunding: 'warning',
  business: 'info',
  private: 'neutral',
  cancelled: 'danger',
  closed: 'neutral',
  failed: 'danger',
  partially_refunded: 'info',
  unpaid: 'warning',
  refunded: 'info',
  reconciliation_required: 'danger',
  manual_review: 'danger',
  verification_retry: 'warning',
  ready: 'success',
  provider_ready: 'success',
  deadline_expired: 'danger',
  declined: 'danger',
  accepted: 'success',
  awaiting_provider_connect: 'warning',
  superAdmin: 'danger',
  developer: 'info',
  provider: 'info',
  company: 'info',
  user: 'neutral',
};

const labelMap: Record<string, string> = {
  in_progress: 'Pågår',
  ready_for_review: 'Klar for godkjenning',
  waiting_for_approval: 'Venter godkjenning',
  awaiting_payment: 'Venter betaling',
  superAdmin: 'Super Admin',
  developer: 'Utvikler',
  provider: 'Tilbyder',
  company: 'Bedrift',
  user: 'Bruker',
  active: 'Aktiv',
  inactive: 'Inaktiv',
  verified: 'Verifisert',
  completed: 'Fullført',
  cancelled: 'Avbrutt',
  pending: 'Venter',
  processing: 'Behandles',
  paid: 'Betalt',
  unpaid: 'Ubetalt',
  refunded: 'Refundert',
  partially_refunded: 'Delvis refundert',
  none: 'Ingen refusjon',
  reconciliation_required: 'Krever avstemming',
  manual_review: 'Manuell kontroll',
  verification_retry: 'Ny verifisering',
  ready: 'Klar',
  provider_ready: 'Tilbyder klar',
  deadline_expired: 'Frist utløpt',
  succeeded: 'Vellykket',
  failed: 'Feilet',
  open: 'Åpen',
  closed: 'Lukket',
  under_review: 'Under behandling',
  resolved: 'Løst',
  dismissed: 'Avvist',
  disputed: 'Tvist',
  declined: 'Avslått',
  accepted: 'Akseptert',
  awaiting_provider_connect: 'Venter på tilbyder',
  // Values the backend writes that showed raw (rescan A-14 / A-18).
  deactivated: 'Slettet (anonymisert)',
  expired: 'Utløpt',
  draft: 'Utkast',
  waiting_for_customer: 'Venter på kunde',
  waiting_for_provider: 'Venter på tilbyder',
  evidence_submitted: 'Bevis innlevert',
  released: 'Utbetalt',
  transferred: 'Overført',
  payment_received: 'Betaling mottatt',
  refund_pending: 'Refusjon pågår',
  refund_failed: 'Refusjon feilet',
  automatically_cancelled: 'Automatisk kansellert',
  waiting_connect: 'Venter på Stripe Connect',
  // Chat, Connect onboarding, payout, chat report, Haster and plan values (rescan A-18).
  requested: 'Forespurt',
  agreed: 'Avtalt',
  contracted: 'Kontrakt inngått',
  restricted: 'Begrenset',
  released_internal: 'Frigitt internt',
  started: 'Startet',
  enabled: 'Aktivert',
  pending_verification: 'Venter på verifisering',
  action_required: 'Handling kreves',
  waiting_for_reporter: 'Venter på rapportør',
  waiting_for_reported_user: 'Venter på rapportert',
  consumed: 'Brukt',
  refunding: 'Refunderes',
  business: 'Bedrift',
  private: 'Privat',
  // User detail (scan3 A-16) and subscriptions.
  deleted: 'Slettet',
  used_up: 'Oppbrukt',
  canceling: 'Avsluttes',
  canceled: 'Avsluttet',
  past_due: 'Betaling feilet',
};

interface AdminStatusBadgeProps {
  status: StatusVariant;
  className?: string;
}

export function AdminStatusBadge({ status, className }: AdminStatusBadgeProps) {
  return (
    <span className={cn('inline-flex', className)}>
      <StatusBadge
        status={status}
        label={labelMap[status] ?? status}
        tone={toneMap[status] ?? 'neutral'}
      />
    </span>
  );
}
