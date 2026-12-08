import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Wallet } from 'lucide-react';
import { getConnectStatus } from '../../api/stripeAPI';
import { useUserStore } from '../../stores/userStore';

/**
 * The reminder for the person doing jobs (Abdi's payments task 1): payouts not set up yet means
 * no money from SafePay. Shown only once the status is known and not ready; nothing while it
 * loads or when the status cannot be read (no false alarm). Same query key as the job page.
 */
export function PayoutReminder() {
  const isAuth = useUserStore((state) => state.isAuthenticated);
  const userId = useUserStore((state) => state.user?._id);
  const { data } = useQuery({
    queryKey: ['connect-readiness', userId],
    queryFn: () => getConnectStatus(),
    enabled: isAuth,
    staleTime: 60 * 1000,
  });
  if (!data || data.payoutReady === true) return null;
  return (
    <div
      data-testid="payout-reminder"
      className="flex flex-col gap-3 rounded-2xl border border-[#F2D38B] bg-[#FDF6E3] p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="flex items-start gap-2.5 text-[0.875rem] leading-relaxed text-[#5C4209]">
        <Wallet size={18} className="mt-0.5 shrink-0" aria-hidden />
        <span>
          <strong className="block font-semibold">Du har ikke satt opp utbetaling ennå</strong>
          For å motta SafePay-betalinger må du ha satt opp utbetaling. Det er gratis via Jobblo med
          Stripe og tar et par minutter.
        </span>
      </p>
      <Link
        to="/settings/payout"
        className="inline-flex h-10 shrink-0 items-center justify-center self-start rounded-full bg-[#2E6641] px-5 text-[0.875rem] font-semibold text-white transition-colors hover:bg-[#255335] sm:self-auto"
      >
        Sett opp utbetaling
      </Link>
    </div>
  );
}
