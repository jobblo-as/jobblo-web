import React from 'react';
import { Alert, Text, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '../ui/Button';
import { cancelDirectOrder, completeDirectOrder } from '../../services/applicants.service';
import { queryKeys } from '../../queryKeys';
import { DIRECT_PAYMENT_METHODS, DIRECT_PAYMENT_WARNING } from '../../constants/directPayment';

/**
 * A job hired without SafePay ("Velg uten SafePay"): the parties pay each other. The owner
 * marks it paid and done ("Marker som betalt og ferdig") or calls it off ("Avlys avtalen");
 * there is no SafePay checkout, payout or dispute for it.
 */
export function DirectOrderActions({
  orderId,
  status,
  paidAt = null,
  onDone,
}: {
  orderId: string;
  status: string;
  /** When the owner marked it paid and done (ISO date), if they did. */
  paidAt?: string | null;
  onDone?: () => void;
}) {
  const queryClient = useQueryClient();
  const action = useMutation({
    mutationFn: (kind: 'complete' | 'cancel') =>
      kind === 'complete' ? completeDirectOrder(orderId) : cancelDirectOrder(orderId),
    onSuccess: (_res, kind) => {
      // Every screen that shows this hire: applicants, my jobs, the job page and Explore
      // (a cancel reopens the job for new applicants).
      for (const queryKey of [
        ['applicants'],
        ['applications'],
        queryKeys.jobs.mine,
        queryKeys.jobs.listRoot,
        queryKeys.jobs.infiniteRoot,
        ['jobs', 'detail'],
        queryKeys.providerOrders.detail(orderId),
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
      Alert.alert(kind === 'complete' ? 'Oppdraget er betalt og ferdig' : 'Avtalen er avlyst');
      onDone?.();
    },
    onError: (error: { response?: { data?: { error?: string } } }) =>
      Alert.alert('Noe gikk galt', error.response?.data?.error || 'Prøv igjen.'),
  });

  const confirm = (kind: 'complete' | 'cancel') =>
    Alert.alert(
      kind === 'complete' ? 'Marker som betalt og ferdig?' : 'Avlys avtalen?',
      kind === 'complete'
        ? 'Bekreft at jobben er gjort og at du har betalt tilbyderen direkte.'
        : 'Oppdraget åpnes igjen for nye søkere.',
      [
        { text: 'Avbryt', style: 'cancel' },
        {
          text: kind === 'complete' ? 'Marker som betalt og ferdig' : 'Avlys',
          style: kind === 'cancel' ? 'destructive' : 'default',
          onPress: () => action.mutate(kind),
        },
      ]
    );

  return (
    <View className="gap-2">
      {status === 'completed' && paidAt ? (
        <Text testID="direct-paid-at" className="text-[0.8125rem] font-semibold text-white">
          Betalt direkte{' '}
          {new Date(paidAt).toLocaleDateString('nb-NO', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          })}
        </Text>
      ) : null}
      <Text className="text-[0.8125rem] leading-5 text-white/80">
        Avtalt uten SafePay. Dere avtaler og betaler direkte. {DIRECT_PAYMENT_METHODS}
      </Text>
      <Text testID="direct-payment-warning" className="text-[0.8125rem] leading-5 text-white/80">
        {DIRECT_PAYMENT_WARNING}
      </Text>
      {status === 'accepted' ? (
        <>
          <Button
            label={action.isPending ? 'Lagrer…' : 'Marker som betalt og ferdig'}
            onPress={() => confirm('complete')}
            disabled={action.isPending}
            fullWidth
          />
          <Button
            label="Avlys avtalen"
            onPress={() => confirm('cancel')}
            disabled={action.isPending}
            variant="secondary"
            fullWidth
          />
        </>
      ) : null}
    </View>
  );
}
