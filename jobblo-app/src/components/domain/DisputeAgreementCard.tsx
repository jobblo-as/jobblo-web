import { useState } from 'react';
import { Alert, Pressable, Text, TextInput, View } from 'react-native';
import { Handshake } from 'lucide-react-native';
import type { Dispute, DisputeAgreementOutcome } from '../../types/Dispute';
import { useDisputeAgreementMutations } from '../../hooks/useDisputes';
import { disputeErrorMessage } from '../../utils/disputeError';
import { TC } from '../../theme/colors';

/**
 * The parties settle a dispute themselves (client rule 2026-12-07: «Both parties agree in the
 * app (payout, refund or split) → executed as agreed»), as on the web (DisputeAgreement.tsx).
 * One side proposes; the other accepts (the money then moves) or declines. The server decides
 * who may do what.
 */
const nok = (n: number) => `${n.toLocaleString('nb-NO')} kr`;
const describe = (a: NonNullable<Dispute['agreement']>, jobPrice: number) =>
  a.outcome === 'release_to_provider'
    ? `Hele oppdragsbeløpet (${nok(jobPrice)}) utbetales til utføreren.`
    : a.outcome === 'full_refund_to_customer'
      ? 'Oppdragsgiveren får hele betalingen tilbake.'
      : `Utføreren får ${nok(a.providerAmount ?? 0)}, oppdragsgiveren får ${nok(a.customerAmount ?? 0)} tilbake.`;

const OPTIONS: [DisputeAgreementOutcome, string][] = [
  ['release_to_provider', 'Alt til utføreren'],
  ['full_refund_to_customer', 'Alt tilbake til oppdragsgiveren'],
  ['split_payment', 'Del beløpet'],
];

export function DisputeAgreementCard({
  orderId,
  dispute,
  viewerRole,
  jobPrice,
}: {
  orderId: string;
  dispute: Dispute;
  viewerRole: 'customer' | 'provider';
  jobPrice: number;
}) {
  const { propose, accept, decline } = useDisputeAgreementMutations(orderId);
  const [choice, setChoice] = useState<DisputeAgreementOutcome>('split_payment');
  const [share, setShare] = useState(String(Math.round(jobPrice / 2)));
  const agreement = dispute.agreement;
  const pending = agreement?.status === 'proposed';
  const mine = pending && agreement?.proposedByRole === viewerRole;
  const theirs = pending && !mine;
  const shareValue = Number(share);
  const shareValid = Number.isInteger(shareValue) && shareValue > 0 && shareValue < jobPrice;
  const busy = propose.isPending || accept.isPending || decline.isPending;
  const fail = (e: unknown) => Alert.alert('Det gikk ikke', disputeErrorMessage(e, 'Prøv igjen.'));

  return (
    <View className="mb-4 rounded-2xl border border-line bg-surface p-5">
      <View className="mb-1 flex-row items-center gap-2">
        <Handshake size={16} color={TC.brandText} />
        <Text className="text-[0.9375rem] font-semibold text-ink">Bli enige selv</Text>
      </View>
      <Text className="mb-3 text-[0.8125rem] leading-5 text-muted">
        Blir dere enige, gjennomføres det med en gang, uten å vente på kundeservice.
      </Text>

      {theirs && agreement ? (
        <View className="gap-3">
          <Text className="text-[0.875rem] leading-5 text-ink">
            <Text className="font-semibold">
              Forslag fra {viewerRole === 'customer' ? 'utføreren' : 'oppdragsgiveren'}:{' '}
            </Text>
            {describe(agreement, jobPrice)}
          </Text>
          <View className="flex-row gap-2">
            <Pressable
              disabled={busy}
              onPress={() =>
                accept.mutate(undefined, {
                  onSuccess: () => Alert.alert('Avtalen er gjennomført'),
                  onError: fail,
                })
              }
              className={['rounded-xl bg-brand px-4 py-2.5', busy ? 'opacity-60' : ''].join(' ')}
            >
              <Text className="text-[0.875rem] font-semibold text-white">Godta</Text>
            </Pressable>
            <Pressable
              disabled={busy}
              onPress={() => decline.mutate(undefined, { onError: fail })}
              className={[
                'rounded-xl border border-line px-4 py-2.5',
                busy ? 'opacity-60' : '',
              ].join(' ')}
            >
              <Text className="text-[0.875rem] font-semibold text-ink">Avslå</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {mine && agreement ? (
        <Text className="mb-3 text-[0.875rem] leading-5 text-ink">
          <Text className="font-semibold">Ditt forslag: </Text>
          {describe(agreement, jobPrice)} Venter på svar.
        </Text>
      ) : null}
      {agreement?.status === 'declined' ? (
        <Text className="mb-3 text-[0.8125rem] text-muted">Det siste forslaget ble avslått.</Text>
      ) : null}

      {!theirs ? (
        <View className="gap-2">
          {OPTIONS.map(([value, label]) => (
            <Pressable
              key={value}
              onPress={() => setChoice(value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: choice === value }}
              className="flex-row items-center gap-2 py-1"
            >
              <View
                className={[
                  'h-4 w-4 rounded-full border',
                  choice === value ? 'border-brand bg-brand' : 'border-line',
                ].join(' ')}
              />
              <Text className="text-[0.875rem] text-ink">{label}</Text>
            </Pressable>
          ))}
          {choice === 'split_payment' ? (
            <View className="flex-row items-center gap-2">
              <Text className="text-[0.875rem] text-ink">Utføreren får</Text>
              <TextInput
                keyboardType="number-pad"
                accessibilityLabel="Beløp til utføreren"
                value={share}
                onChangeText={(t) => setShare(t.replace(/\D/g, ''))}
                className="w-24 rounded-lg border border-line px-2 py-1.5 text-right text-[0.875rem] text-ink"
              />
              <Text className="text-[0.875rem] text-muted">kr av {nok(jobPrice)}</Text>
            </View>
          ) : null}
          <Pressable
            disabled={busy || (choice === 'split_payment' && !shareValid)}
            onPress={() =>
              propose.mutate(
                {
                  outcome: choice,
                  ...(choice === 'split_payment' ? { providerAmount: shareValue } : {}),
                },
                {
                  onSuccess: () => Alert.alert('Forslaget er sendt til den andre parten'),
                  onError: fail,
                }
              )
            }
            className={[
              'mt-1 self-start rounded-xl bg-brand px-4 py-2.5',
              busy || (choice === 'split_payment' && !shareValid) ? 'opacity-60' : '',
            ].join(' ')}
          >
            <Text className="text-[0.875rem] font-semibold text-white">
              {mine ? 'Endre forslaget' : 'Send forslag'}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
