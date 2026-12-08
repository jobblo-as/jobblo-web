import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { startPromotion } from '../api/promotionAPI';
import { errorBody } from '../utils/getErrorMessage';

/**
 * Start paying for «Fremhev annonsen». One copy for the job page card and the owner menu
 * (scan3 W-10: the menu's copy stayed silent without a payment link and never refreshed the
 * job when it was already promoted).
 */
export function useStartPromotionMutation(jobId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => startPromotion(jobId),
    onSuccess: ({ redirectUrl }) => {
      if (redirectUrl) {
        window.location.assign(redirectUrl);
        return;
      }
      // No payment link: say so (the click used to end in silence).
      toast.error('Kunne ikke åpne betalingen. Prøv igjen om litt.');
    },
    onError: (err) => {
      const body = errorBody<{ code?: string }>(err);
      toast.error(body?.error || body?.message || 'Kunne ikke starte betalingen. Prøv igjen.');
      if (body?.code === 'ALREADY_PROMOTED')
        void queryClient.invalidateQueries({ queryKey: ['jobDetail', jobId] });
    },
  });
}
