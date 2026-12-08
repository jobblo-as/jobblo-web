import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  deleteRenovationPlan,
  getRenovationCatalogue,
  getSharedRenovationPlan,
  listRenovationPlans,
  listRenovationProjects,
  getProjectOffers,
  getRenovationContract,
  updateRenovationContract,
  signRenovationContract,
  startBankidSigning,
  refreshBankidSigning,
  cancelBankidSigning,
  cancelRenovationContract,
  acceptProjectOffer,
  postRenovationEstimate,
  postRenovationFacts,
  saveRenovationPlan,
  shareRenovationPlan,
  unshareRenovationPlan,
  type ProjectFilters,
  type SavedPlanBody,
} from './renovationAPI';

export const renovationKeys = {
  catalogue: ['renovation-catalogue'] as const,
  plans: ['renovation-plans'] as const,
  shared: (shareId: string) => ['renovation-shared', shareId] as const,
  projects: (filters: ProjectFilters) => ['renovation-projects', filters] as const,
  offers: (projectId: string) => ['renovation-offers', projectId] as const,
  contract: (projectId: string) => ['renovation-contract', projectId] as const,
};

/** The contract for a project with an accepted offer (its two parties only). */
export const useRenovationContract = (projectId: string) =>
  useQuery({
    queryKey: renovationKeys.contract(projectId),
    queryFn: () => getRenovationContract(projectId),
    retry: false,
  });

/** Editing and signing both return the new contract: it replaces the cached one. */
export const useRenovationContractActions = (projectId: string) => {
  const queryClient = useQueryClient();
  const onSuccess = (contract: Awaited<ReturnType<typeof getRenovationContract>>) =>
    queryClient.setQueryData(renovationKeys.contract(projectId), contract);
  return {
    update: useMutation({ mutationFn: updateRenovationContract, onSuccess }),
    sign: useMutation({ mutationFn: signRenovationContract, onSuccess }),
    startBankid: useMutation({ mutationFn: startBankidSigning }),
    refreshBankid: useMutation({ mutationFn: () => refreshBankidSigning(projectId), onSuccess }),
    cancelBankid: useMutation({ mutationFn: () => cancelBankidSigning(projectId), onSuccess }),
    // Cancelling closes the project too: its offers and the project lists change.
    cancel: useMutation({
      mutationFn: cancelRenovationContract,
      onSuccess: (contract) => {
        onSuccess(contract);
        queryClient.invalidateQueries({ queryKey: renovationKeys.offers(projectId) });
        queryClient.invalidateQueries({ queryKey: ['renovation-projects'] });
      },
    }),
  };
};

/** The offers on one of the user's renovation projects. */
export const useProjectOffers = (projectId: string) =>
  useQuery({
    queryKey: renovationKeys.offers(projectId),
    queryFn: () => getProjectOffers(projectId),
    retry: false,
  });

/** Accepting takes the project: its offers and the project lists change. */
export const useAcceptProjectOffer = (projectId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: acceptProjectOffer,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: renovationKeys.offers(projectId) });
      queryClient.invalidateQueries({ queryKey: ['renovation-projects'] });
      queryClient.invalidateQueries({ queryKey: ['jobRequests'] });
    },
  });
};

/** The "Oppussing" page; the last page stays on screen while a new filter loads. */
export const useRenovationProjects = (filters: ProjectFilters) =>
  useQuery({
    queryKey: renovationKeys.projects(filters),
    queryFn: () => listRenovationProjects(filters),
    placeholderData: keepPreviousData,
  });

export const useRenovationCatalogue = () =>
  useQuery({
    queryKey: renovationKeys.catalogue,
    queryFn: getRenovationCatalogue,
    staleTime: 1000 * 60 * 60,
  });

export const useRenovationEstimate = () => useMutation({ mutationFn: postRenovationEstimate });

export const useRenovationFacts = () => useMutation({ mutationFn: postRenovationFacts });

export const useRenovationPlans = (enabled: boolean) =>
  useQuery({ queryKey: renovationKeys.plans, queryFn: listRenovationPlans, enabled });

export const useSharedRenovationPlan = (shareId: string) =>
  useQuery({
    queryKey: renovationKeys.shared(shareId),
    queryFn: () => getSharedRenovationPlan(shareId),
    retry: false,
  });

/** Save, delete and share all change the "Mine planer" list. */
export const useRenovationPlanActions = () => {
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: renovationKeys.plans });
  return {
    save: useMutation({
      mutationFn: ({ id, body }: { id: string | null; body: SavedPlanBody }) =>
        saveRenovationPlan(id, body),
      onSuccess,
    }),
    remove: useMutation({ mutationFn: deleteRenovationPlan, onSuccess }),
    share: useMutation({ mutationFn: shareRenovationPlan, onSuccess }),
    unshare: useMutation({ mutationFn: unshareRenovationPlan, onSuccess }),
  };
};
