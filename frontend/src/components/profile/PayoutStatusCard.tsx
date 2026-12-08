import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Wallet } from 'lucide-react';
import { getConnectStatus } from '../../api/stripeAPI';
import { useUserStore } from '../../stores/userStore';

/**
 * Payments spec: the profile shows the Stripe payout status (Not set up / Pending / Ready) with
 * a button to finish the setup. Owner only. Same query as PayoutReminder; nothing while it loads
 * or when the status cannot be read (no false alarm). jobblo-app/src/utils/payoutStatus.ts has
 * the same three stages.
 */

type ConnectSummary = {
  hasAccount?: boolean;
  payoutReady?: boolean;
  payoutOnboardingStatus?: string;
  needsDirectAccount?: boolean;
};

export type PayoutStage = 'none' | 'pending' | 'ready';

function payoutStage(status?: ConnectSummary | null): PayoutStage | null {
  if (!status) return null;
  if (status.payoutReady === true) return 'ready';
  // A provider who must set up the new account (point 2) starts again.
  if (!status.hasAccount || status.payoutOnboardingStatus === 'none' || status.needsDirectAccount)
    return 'none';
  return 'pending';
}

const STAGES: Record<PayoutStage, { label: string; text: string; action: string }> = {
  none: {
    label: 'Ikke satt opp',
    text: 'Sett opp utbetaling for å få betalt med SafePay. Det er gratis via Jobblo med Stripe og tar et par minutter.',
    action: 'Sett opp utbetaling',
  },
  pending: {
    label: 'Venter',
    text: 'Oppsettet hos Stripe er ikke ferdig, eller Stripe sjekker opplysningene dine. Fullfør det for å få betalt med SafePay.',
    action: 'Fullfør oppsettet',
  },
  ready: {
    label: 'Klar for utbetalinger',
    text: 'Du kan få betalt med SafePay.',
    action: 'Se utbetaling',
  },
};

const BADGE: Record<PayoutStage, string> = {
  none: 'bg-[#FDF6E3] text-[#5C4209]',
  pending: 'bg-[#FDF6E3] text-[#5C4209]',
  ready: 'bg-[#EAF1E9] text-[#2E6641]',
};

export function PayoutStatusCard({
  isOwnProfile,
  className = '',
}: {
  isOwnProfile: boolean;
  className?: string;
}) {
  const isAuth = useUserStore((state) => state.isAuthenticated);
  const userId = useUserStore((state) => state.user?._id);
  const { data } = useQuery({
    queryKey: ['connect-readiness', userId],
    queryFn: () => getConnectStatus<ConnectSummary>(),
    enabled: isAuth && isOwnProfile,
    staleTime: 60 * 1000,
  });
  const stage = isOwnProfile ? payoutStage(data) : null;
  if (!stage) return null;
  const copy = STAGES[stage];

  return (
    <section
      data-testid="payout-status-card"
      data-stage={stage}
      className={`rounded-3xl border p-5 ${
        stage === 'ready' ? 'border-[#E6E7E1] bg-white' : 'border-[#F2D38B] bg-[#FFFCF4]'
      } ${className}`}
    >
      <div className="flex items-start gap-3">
        <Wallet size={20} strokeWidth={2.2} className="mt-0.5 shrink-0 text-[#2E6641]" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[0.9375rem] font-bold tracking-[-0.02em] text-[#0B0B0B]">
              Utbetaling med Stripe
            </h2>
            <span
              data-testid="payout-status-label"
              className={`rounded-full px-2.5 py-0.5 text-[0.75rem] font-semibold ${BADGE[stage]}`}
            >
              {copy.label}
            </span>
          </div>
          <p className="mt-1 text-[0.8125rem] leading-relaxed text-[#63665F]">{copy.text}</p>
          <Link
            to="/settings/payout"
            className={`mt-3 inline-flex h-9 items-center justify-center rounded-full px-4 text-[0.8125rem] font-semibold transition-colors ${
              stage === 'ready'
                ? 'border border-[#E6E7E1] text-[#0B0B0B] hover:bg-[#F4F5F1]'
                : 'bg-[#2E6641] text-white hover:bg-[#255335]'
            }`}
          >
            {copy.action}
          </Link>
        </div>
      </div>
    </section>
  );
}
