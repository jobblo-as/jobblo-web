import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Handshake } from 'lucide-react';
import { toast } from 'react-hot-toast';
import {
  acceptDisputeAgreement,
  declineDisputeAgreement,
  proposeDisputeAgreement,
  type DisputeAgreementOutcome,
} from '../../api/safePayAPI';
import type { Dispute } from '../../features/disputes/hooks';
import { getErrorMessage } from '../../utils/getErrorMessage';
import type { DisputeViewerRole } from '../../constants/disputes';

/**
 * The parties settle a dispute themselves (client rule 2026-12-07: «Both parties agree in the
 * app (payout, refund or split) → executed as agreed»). One side proposes; the other accepts
 * (the money then moves as agreed) or declines. The server checks who may do what.
 */
const describe = (
  a: { outcome: string; providerAmount?: number; customerAmount?: number },
  jobPrice: number
) =>
  a.outcome === 'release_to_provider'
    ? `Hele oppdragsbeløpet (${jobPrice.toLocaleString('nb-NO')} kr) utbetales til utføreren.`
    : a.outcome === 'full_refund_to_customer'
      ? 'Oppdragsgiveren får hele betalingen tilbake.'
      : `Utføreren får ${(a.providerAmount ?? 0).toLocaleString('nb-NO')} kr, oppdragsgiveren får ${(a.customerAmount ?? 0).toLocaleString('nb-NO')} kr tilbake.`;

export const DisputeAgreement: React.FC<{
  orderId: string;
  dispute: Dispute;
  viewerRole: DisputeViewerRole;
  jobPrice: number;
}> = ({ orderId, dispute, viewerRole, jobPrice }) => {
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<DisputeAgreementOutcome>('split_payment');
  const [share, setShare] = useState(String(Math.round(jobPrice / 2)));
  const refresh = () =>
    queryClient.invalidateQueries({
      predicate: (q) => q.queryKey.includes(orderId) || q.queryKey.includes('dispute'),
    });
  const onError = (err: unknown) => toast.error(getErrorMessage(err, 'Det gikk ikke. Prøv igjen.'));

  const propose = useMutation({
    mutationFn: () =>
      proposeDisputeAgreement(orderId, {
        outcome: choice,
        ...(choice === 'split_payment' ? { providerAmount: Number(share) } : {}),
      }),
    onSuccess: () => {
      toast.success('Forslaget er sendt til den andre parten.');
      void refresh();
    },
    onError,
  });
  const accept = useMutation({
    mutationFn: () => acceptDisputeAgreement(orderId),
    onSuccess: () => {
      toast.success('Avtalen er gjennomført.');
      void refresh();
    },
    onError,
  });
  const decline = useMutation({
    mutationFn: () => declineDisputeAgreement(orderId),
    onSuccess: () => {
      toast('Forslaget er avslått.');
      void refresh();
    },
    onError,
  });

  const agreement = dispute.agreement;
  const pending = agreement?.status === 'proposed';
  const mine = pending && agreement?.proposedByRole === viewerRole;
  const theirs = pending && !mine;
  const shareValue = Number(share);
  const shareValid = Number.isInteger(shareValue) && shareValue > 0 && shareValue < jobPrice;
  const busy = propose.isPending || accept.isPending || decline.isPending;

  return (
    <div
      data-testid="dispute-agreement"
      className="rounded-xl border border-[#c6f0d8] bg-[#f6fbf7] p-3.5"
    >
      <p className="mb-1 flex items-center gap-1.5 text-[12px] font-bold text-[#2d4a3e]">
        <Handshake size={14} /> Bli enige selv
      </p>
      <p className="mb-3 text-[12px] text-gray-600">
        Blir dere enige, gjennomføres det med en gang, uten å vente på kundeservice.
      </p>

      {theirs && agreement && (
        <div data-testid="agreement-theirs" className="space-y-2">
          <p className="text-[13px] text-gray-800">
            <b>Forslag fra {viewerRole === 'customer' ? 'utføreren' : 'oppdragsgiveren'}:</b>{' '}
            {describe(agreement, jobPrice)}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => accept.mutate()}
              className="h-9 rounded-xl bg-[#2d4a3e] px-4 text-[13px] font-bold text-white disabled:opacity-50"
            >
              Godta
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => decline.mutate()}
              className="h-9 rounded-xl border border-gray-300 bg-white px-4 text-[13px] font-bold text-gray-800 disabled:opacity-50"
            >
              Avslå
            </button>
          </div>
        </div>
      )}

      {mine && agreement && (
        <p data-testid="agreement-mine" className="mb-3 text-[13px] text-gray-800">
          <b>Ditt forslag:</b> {describe(agreement, jobPrice)} Venter på svar.
        </p>
      )}
      {agreement?.status === 'declined' && (
        <p className="mb-3 text-[12px] text-gray-500">Det siste forslaget ble avslått.</p>
      )}

      {!theirs && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (choice !== 'split_payment' || shareValid) propose.mutate();
          }}
        >
          {(
            [
              ['release_to_provider', 'Alt til utføreren'],
              ['full_refund_to_customer', 'Alt tilbake til oppdragsgiveren'],
              ['split_payment', 'Del beløpet'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 text-[13px] text-gray-800">
              <input
                type="radio"
                name="agreement-outcome"
                checked={choice === value}
                onChange={() => setChoice(value)}
                className="accent-[#2d4a3e]"
              />
              {label}
            </label>
          ))}
          {choice === 'split_payment' && (
            <label className="flex items-center gap-2 text-[13px] text-gray-700">
              Utføreren får
              <input
                inputMode="numeric"
                aria-label="Beløp til utføreren"
                value={share}
                onChange={(e) => setShare(e.target.value.replace(/\D/g, ''))}
                aria-invalid={!shareValid}
                className="w-24 rounded-lg border border-gray-300 px-2 py-1 text-right"
              />
              kr av {jobPrice.toLocaleString('nb-NO')} kr
            </label>
          )}
          <button
            type="submit"
            disabled={busy || (choice === 'split_payment' && !shareValid)}
            className="h-9 rounded-xl bg-[#2d4a3e] px-4 text-[13px] font-bold text-white disabled:opacity-50"
          >
            {mine ? 'Endre forslaget' : 'Send forslag'}
          </button>
        </form>
      )}
    </div>
  );
};
