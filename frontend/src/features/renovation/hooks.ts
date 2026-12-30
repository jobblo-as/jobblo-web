import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getRenovationCatalogue,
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
  type ProjectFilters,
} from './renovationAPI';

export const renovationKeys = {
  catalogue: ['renovation-catalogue'] as const,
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
