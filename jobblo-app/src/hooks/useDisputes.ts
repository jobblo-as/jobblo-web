import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { queryKeys } from '../queryKeys';
import {
  acceptDisputeAgreement,
  addDisputeMessage,
  declineDisputeAgreement,
  getDisputeByOrder,
  openDispute,
  proposeDisputeAgreement,
} from '../services/disputes.service';
import type { Dispute, OpenDisputeInput, OpenDisputeResponse } from '../types/Dispute';

/**
 * There is no user-facing "list my disputes" endpoint, so disputes are only ever
 * read one order at a time — hence a single `disputes.byOrder` key and no list key.
 */
export function useDisputeByOrder(orderId: string) {
  return useQuery<Dispute | null>({
    queryKey: queryKeys.disputes.byOrder(orderId),
    queryFn: () => getDisputeByOrder(orderId),
    enabled: !!orderId,
    // No auto-retry: a failed load shows an in-screen "Prøv igjen" instead.
    retry: false,
  });
}

/**
 * The order's own screens carry the activeDispute flag; the lists show the order's state too
 * (a provider who opened a dispute saw "Jobb pågår" in their own applications until a refetch).
 */
function invalidateDisputeQueries(queryClient: QueryClient, orderId: string) {
  for (const queryKey of [
    queryKeys.disputes.byOrder(orderId),
    queryKeys.providerOrders.all,
    queryKeys.safepay.checkout(orderId),
    queryKeys.applications.root,
    ['applicants'],
    queryKeys.jobs.mine,
    queryKeys.safepay.history,
  ]) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

export function useOpenDisputeMutation(orderId: string) {
  const queryClient = useQueryClient();
  return useMutation<OpenDisputeResponse, unknown, OpenDisputeInput>({
    mutationFn: (payload) => openDispute(orderId, payload),
    retry: 0,
    onSuccess: () => invalidateDisputeQueries(queryClient, orderId),
  });
}

export function useAddDisputeMessageMutation(orderId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ disputeId, message }: { disputeId: string; message: string }) =>
      addDisputeMessage(disputeId, message),
    retry: 0,
    // No optimistic insert: message _ids are server-generated, so the thread waits
    // for the refetch rather than reconciling a fake id.
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.disputes.byOrder(orderId) }),
  });
}

/**
 * Fetches the order's dispute on demand. Used to recover from the backend's
 * "already an active dispute" 400 by opening the real dispute instead of guessing an id.
 */
export function useFetchDisputeByOrder() {
  const queryClient = useQueryClient();
  return useCallback(
    (orderId: string) =>
      queryClient.fetchQuery({
        queryKey: queryKeys.disputes.byOrder(orderId),
        queryFn: () => getDisputeByOrder(orderId),
        staleTime: 0,
        retry: false,
      }),
    [queryClient]
  );
}

/** Propose, accept or decline the parties' own settlement; every outcome refreshes the order. */
export function useDisputeAgreementMutations(orderId: string) {
  const queryClient = useQueryClient();
  const done = () => invalidateDisputeQueries(queryClient, orderId);
  return {
    propose: useMutation({
      mutationFn: (body: Parameters<typeof proposeDisputeAgreement>[1]) =>
        proposeDisputeAgreement(orderId, body),
      retry: 0,
      onSuccess: done,
    }),
    accept: useMutation({
      mutationFn: () => acceptDisputeAgreement(orderId),
      retry: 0,
      onSuccess: done,
    }),
    decline: useMutation({
      mutationFn: () => declineDisputeAgreement(orderId),
      retry: 0,
      onSuccess: done,
    }),
  };
}
