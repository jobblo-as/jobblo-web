import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import * as safePayApi from '../../api/admin/safepay';
import type { SafePayFinanceSummary, SafePayQuery, DisputesQuery } from '../../types/admin/safepay';

const keys = {
  safePayList: (q: SafePayQuery) => ['admin', 'safepay', 'list', q] as const,
  safePaySummary: () => ['admin', 'safepay', 'summary'] as const,
  safePayFinanceSummary: (mode: SafePayFinanceSummary['mode']) =>
    ['admin', 'safepay', 'finance-summary', mode] as const,
  safePayDetail: (id: string) => ['admin', 'safepay', 'detail', id] as const,
  safePayTimeline: (id: string) => ['admin', 'safepay', 'timeline', id] as const,
  disputesList: (q: DisputesQuery) => ['admin', 'disputes', 'list', q] as const,
  disputesSummary: () => ['admin', 'disputes', 'summary'] as const,
  disputeDetail: (id: string) => ['admin', 'disputes', 'detail', id] as const,
};

export const useSafePayList = (q: SafePayQuery) =>
  useQuery({
    queryKey: keys.safePayList(q),
    queryFn: () => safePayApi.fetchSafePayList(q),
    staleTime: 20_000,
    placeholderData: (p) => p,
  });

export const useSafePayFinanceSummary = (mode: SafePayFinanceSummary['mode']) =>
  useQuery({
    queryKey: keys.safePayFinanceSummary(mode),
    queryFn: () => safePayApi.fetchSafePayFinanceSummary(mode),
    staleTime: 30_000,
  });

export const useSafePayDetail = (orderId: string) =>
  useQuery({
    queryKey: keys.safePayDetail(orderId),
    queryFn: () => safePayApi.fetchSafePayDetail(orderId),
    enabled: !!orderId,
    staleTime: 30_000,
  });

export const useSafePayTimeline = (orderId: string) =>
  useQuery({
    queryKey: keys.safePayTimeline(orderId),
    queryFn: () => safePayApi.fetchSafePayTimeline(orderId),
    enabled: !!orderId,
    staleTime: 30_000,
  });

export const useSafePayChat = (
  orderId: string,
  accessReason: string,
  enabled: boolean,
  auditMode = false
) =>
  useQuery({
    queryKey: ['admin', 'safepay', 'chat', orderId, accessReason],
    queryFn: () => safePayApi.fetchSafePayChat(orderId, accessReason, auditMode),
    enabled: enabled && !!orderId && accessReason.trim().length >= 5,
    staleTime: 0, // Always re-fetch so each access is freshly logged
    retry: false,
  });

export const useAdminDisputes = (q: DisputesQuery) =>
  useQuery({
    queryKey: keys.disputesList(q),
    queryFn: () => safePayApi.fetchAdminDisputes(q),
    staleTime: 20_000,
    placeholderData: (p) => p,
  });

export const useDisputesSummary = () =>
  useQuery({
    queryKey: keys.disputesSummary(),
    queryFn: safePayApi.fetchDisputesSummary,
    staleTime: 30_000,
  });

export const useDisputeById = (id: string) =>
  useQuery({
    queryKey: keys.disputeDetail(id),
    queryFn: () => safePayApi.fetchDisputeById(id),
    enabled: !!id,
    staleTime: 20_000,
  });

export const useAssignDispute = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => safePayApi.assignDispute(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'disputes'] });
      toast.success('Tvist tildelt.');
    },
    onError: (e: { response?: { data?: { message?: string } } }) =>
      toast.error(e?.response?.data?.message ?? 'Feil.'),
  });
};

export const useResolveDispute = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: string;
      payload: Parameters<typeof safePayApi.resolveDispute>[1];
    }) => safePayApi.resolveDispute(id, payload),
    onSuccess: ({ pending, message }) => {
      qc.invalidateQueries({ queryKey: ['admin', 'disputes'] });
      qc.invalidateQueries({ queryKey: ['admin', 'safepay'] });
      qc.invalidateQueries({ queryKey: ['admin', 'orders'] });
      if (pending) {
        toast(message || 'Refusjonen behandles fortsatt av Stripe. Tvisten er ikke løst ennå.');
        return;
      }
      toast.success('Tvist løst.');
    },
    onError: (e: { response?: { data?: { message?: string } } }) =>
      toast.error(e?.response?.data?.message ?? 'Kunne ikke løse tvist.'),
  });
};

export const useRetryTimeoutRefund = (orderId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => safePayApi.retryTimeoutRefund(orderId),
    onSuccess: ({ result, message }) => {
      qc.invalidateQueries({ queryKey: ['admin', 'safepay'] });
      if (result === 'refunded' || result === 'pending') toast.success(message);
      else toast.error(message);
    },
    onError: (err: unknown) => {
      const data = (err as { response?: { data?: { message?: string; error?: string } } })?.response
        ?.data;
      toast.error(data?.message || data?.error || 'Kunne ikke starte ny refusjon.');
    },
  });
};

export const useReopenDispute = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      safePayApi.reopenDispute(id, reason),
    // Reopening puts the order and its payment back to `disputed`: the SafePay and Orders
    // pages showed the old status until a reload.
    onSuccess: () => {
      for (const key of [
        ['admin', 'disputes'],
        ['admin', 'safepay'],
        ['admin', 'orders'],
        ['admin', 'order-detail'],
      ])
        qc.invalidateQueries({ queryKey: key });
      toast.success('Tvist gjenåpnet.');
    },
    // The server says why (money already moved, another active dispute, payout in review).
    onError: (e: { response?: { data?: { message?: string } } }) =>
      toast.error(e?.response?.data?.message ?? 'Kunne ikke gjenåpne tvist.'),
  });
};

export const useAddInternalNote = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) =>
      safePayApi.addInternalNote(id, note),
    onSuccess: (_, { id }) => {
      qc.invalidateQueries({ queryKey: keys.disputeDetail(id) });
      toast.success('Notat lagret.');
    },
    onError: () => toast.error('Kunne ikke lagre notat.'),
  });
};
