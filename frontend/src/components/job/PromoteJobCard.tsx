import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { Loader2, Zap } from 'lucide-react';
import { getPromotionConfig, refreshPromotion } from '../../api/promotionAPI';
import { useStartPromotionMutation } from '../../hooks/useStartPromotionMutation';
import { dateFormatter } from '../../utils/dateFormatter';

/** «i 24 timer», «i 3 dager», «i 90 minutter». */
const durationText = (minutes: number) => {
  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return days === 1 ? 'i 24 timer' : `i ${days} dager`;
  }
  if (minutes % 60 === 0) return `i ${minutes / 60} timer`;
  return `i ${minutes} minutter`;
};

/**
 * The owner's «Fremhev annonsen» (subscriptions spec section 7): pay (Stripe, as Hast), and the job
 * shows «Sponset» and comes right after «Haster» jobs in the list. Separate from «Haster».
 * Also handles the return from the payment (`?promotion=<reference>`): the server reads the payment
 * there before anything is promoted.
 */
export default function PromoteJobCard({
  jobId,
  promoted,
  promotedUntil,
}: {
  jobId: string;
  promoted?: boolean;
  promotedUntil?: string | null;
}) {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const { data: config } = useQuery({
    queryKey: ['promotionConfig'],
    queryFn: getPromotionConfig,
    staleTime: 5 * 60 * 1000,
  });

  const start = useStartPromotionMutation(jobId);

  // Back from the payment: confirm with the server, a few times while it settles. (StrictMode's
  // second run takes over from the first, cancelled one; the toast ids keep it to one message.)
  useEffect(() => {
    const reference = searchParams.get('promotion');
    if (!reference) return;
    setSearchParams(
      (params) => {
        params.delete('promotion');
        return params;
      },
      { replace: true }
    );
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 8 && !cancelled; attempt += 1) {
        try {
          const { status } = await refreshPromotion(reference);
          if (cancelled) return;
          if (status === 'paid') {
            toast.success('Betalt. Annonsen er fremhevet.', { id: 'promotion-return' });
            void queryClient.invalidateQueries({ queryKey: ['jobDetail', jobId] });
            return;
          }
          if (status === 'expired' || status === 'cancelled') {
            toast('Betalingen ble ikke fullført. Annonsen er ikke fremhevet.', {
              id: 'promotion-return',
            });
            return;
          }
        } catch {
          // Retry below: the payment may still be settling.
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      if (!cancelled)
        toast('Betalingen bekreftes fortsatt. Annonsen fremheves når den er klar.', {
          id: 'promotion-return',
        });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const running = promoted && (!promotedUntil || new Date(promotedUntil) > new Date());
  if (running) {
    return (
      <p
        data-testid="promotion-active"
        className="flex items-center gap-2 rounded-2xl bg-[#EAF1E9] px-4 py-3 text-[0.8125rem] leading-relaxed text-[#2E6641]"
      >
        <Zap size={15} strokeWidth={2.4} aria-hidden />
        {promotedUntil
          ? `Fremhevet til ${dateFormatter.format(promotedUntil, "d. MMMM 'kl.' HH:mm")}.`
          : 'Annonsen er fremhevet.'}
      </p>
    );
  }
  if (!config?.enabled) return null;

  return (
    <div
      data-testid="promote-job"
      className="rounded-2xl border border-jb-line bg-white px-4 py-4 text-[0.875rem] text-[#30332F]"
    >
      <p className="font-semibold">Fremhev annonsen</p>
      <p className="mt-1 text-[0.8125rem] leading-relaxed text-[#63665F]">
        Vises som «Sponset» og kommer høyere i listen {durationText(config.durationMinutes)}. Ingen
        automatisk fornyelse.
      </p>
      <button
        type="button"
        onClick={() => start.mutate()}
        disabled={start.isPending}
        className="mt-3 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#2E6641] text-[0.875rem] font-semibold text-white transition hover:bg-[#255335] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/25 disabled:opacity-60"
      >
        {start.isPending && <Loader2 size={16} className="animate-spin" aria-hidden />}
        Betal {config.priceNok} kr
      </button>
    </div>
  );
}
