import React, { useState } from 'react';
import { ActivityIndicator, Image, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Hammer } from 'lucide-react-native';
import { ScreenHeader } from '../../src/components/ui/ScreenHeader';
import { Button } from '../../src/components/ui/Button';
import { Card } from '../../src/components/ui/Card';
import { ConfirmDialog } from '../../src/components/ui/ConfirmDialog';
import { ErrorState } from '../../src/components/ui/ErrorState';
import { queryKeys } from '../../src/queryKeys';
import {
  AGREEMENT_NOTICE,
  acceptProjectOffer,
  getProjectOffers,
  vatLabel,
  type ProjectOffer,
  type ProjectOffers,
} from '../../src/services/renovation.service';
import { TC } from '../../src/theme/colors';
import { withVat } from '../../src/features/renovation/contractRules';

const kr = (value: number) => `${value.toLocaleString('nb-NO')} kr`;
const range = (low: number, high: number) =>
  low === high ? kr(low) : `${low.toLocaleString('nb-NO')}–${kr(high)}`;
const date = (value: string) =>
  new Date(value).toLocaleDateString('nb-NO', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * How an offer's price sits against the customer's budget and Jobblo's estimate (as the web).
 * `price` is what the customer pays, VAT included, since budget and estimate are too.
 */
function comparisons(price: number, project: ProjectOffers['project']) {
  const notes: { text: string; good: boolean }[] = [];
  if (project.budget !== null)
    notes.push(
      price <= project.budget
        ? { text: 'Innenfor budsjettet ditt', good: true }
        : { text: `${kr(price - project.budget)} over budsjettet ditt`, good: false }
    );
  if (project.estimate) {
    const { low, high } = project.estimate;
    notes.push(
      price < low
        ? { text: 'Under Jobblos prisanslag', good: true }
        : price <= high
          ? { text: 'Innenfor Jobblos prisanslag', good: true }
          : { text: 'Over Jobblos prisanslag', good: false }
    );
  }
  return notes;
}

const errorText = (error: unknown, fallback: string) => {
  const data = (error as { response?: { data?: { error?: string; message?: string } } })?.response
    ?.data;
  return data?.error || data?.message || fallback;
};

/**
 * The customer's offers on one renovation project, side by side next to their budget and
 * Jobblo's estimate (renovation PDF section 10; same as the web's /oppussing/:id/tilbud).
 * Accepting one takes the project; questions go in each offer's chat.
 */
export default function RenovationOffersScreen() {
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<ProjectOffer | null>(null);
  const query = useQuery({
    queryKey: queryKeys.renovation.offers(id),
    queryFn: () => getProjectOffers(id),
    enabled: Boolean(id),
    retry: false,
  });
  const acceptMutation = useMutation({
    mutationFn: acceptProjectOffer,
    onSuccess: () => {
      setConfirming(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.renovation.offers(id) });
      // Accepting takes the project: the list, its contract, the job and its applicants
      // all change (they kept "Åpen for tilbud" and no contract until refetched).
      void queryClient.invalidateQueries({ queryKey: queryKeys.renovation.projectsRoot });
      void queryClient.invalidateQueries({ queryKey: queryKeys.renovation.contract(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.jobs.detail(id) });
      void queryClient.invalidateQueries({ queryKey: ['applicants'] });
    },
  });

  const openChat = (chatId: string) =>
    router.push({ pathname: '/(app)/messages/[chatId]', params: { chatId } });

  if (query.isLoading)
    return (
      <View className="flex-1 items-center justify-center bg-page">
        <ActivityIndicator color={TC.brand} />
      </View>
    );
  if (query.isError || !query.data)
    return (
      <View className="flex-1 bg-page px-4 pt-3">
        <ScreenHeader title="Tilbud" backLabel="Tilbake" />
        <ErrorState
          title="Fant ikke prosjektet."
          actionLabel="Prøv igjen"
          onAction={() => void query.refetch()}
        />
      </View>
    );

  const { project, offers, acceptedRequestId } = query.data;
  const accepted = offers.find((o) => o._id === acceptedRequestId);

  return (
    <ScrollView
      className="flex-1 bg-page"
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32 }}
    >
      <ScreenHeader title="Tilbud" subtitle={project.title} icon={Hammer} backLabel="Tilbake" />

      <Card className="mb-4 flex-row gap-4 p-4">
        <View className="flex-1">
          <Text className="text-[0.8125rem] text-muted">Ditt budsjett</Text>
          <Text className="text-[1rem] font-semibold text-ink">
            {project.budget !== null ? kr(project.budget) : 'Ikke oppgitt'}
          </Text>
        </View>
        <View className="flex-1">
          <Text className="text-[0.8125rem] text-muted">Jobblos prisanslag</Text>
          <Text className="text-[1rem] font-semibold text-ink">
            {project.estimate ? range(project.estimate.low, project.estimate.high) : '–'}
          </Text>
        </View>
      </Card>

      {accepted ? (
        <View className="mb-4 rounded-2xl border border-brand bg-tint p-4">
          <Text className="font-semibold text-brand-text">
            Du har godtatt tilbudet fra {accepted.business.name}
          </Text>
          <Text className="mt-1 text-[0.875rem] leading-5 text-brand-text">
            De andre bedriftene har fått beskjed om at prosjektet er tatt. Avtal detaljene videre i
            chatten.
          </Text>
          <View className="mt-3 gap-2">
            <Button
              label="Se og signer avtalen"
              onPress={() =>
                router.push({ pathname: '/(app)/renovation-contract', params: { id } })
              }
            />
            {accepted.chatId ? (
              <Button
                variant="secondary"
                label="Gå til chatten"
                onPress={() => openChat(accepted.chatId!)}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {offers.length === 0 ? (
        <Text className="mt-6 text-center text-[0.9375rem] leading-6 text-muted">
          Ingen tilbud ennå. Bedrifter med bedriftsabonnement ser prosjektet ditt og kan sende
          tilbud.
        </Text>
      ) : (
        offers.map((offer) => {
          const isAccepted = offer._id === acceptedRequestId;
          const payable = withVat(offer.offer.price, offer.offer.vatIncluded);
          const canAccept = !acceptedRequestId && offer.status === 'pending' && !offer.expired;
          const badge = isAccepted
            ? 'Godtatt'
            : offer.status === 'declined'
              ? 'Ikke valgt'
              : offer.expired
                ? 'Utløpt'
                : null;
          return (
            <Card
              key={offer._id}
              className={`mb-3 p-4 ${isAccepted ? 'border-brand' : ''} ${acceptedRequestId && !isAccepted ? 'opacity-60' : ''}`}
            >
              <View className="flex-row items-center justify-between gap-3">
                <View className="flex-1 flex-row items-center gap-3">
                  {offer.business.avatarUrl ? (
                    <Image
                      source={{ uri: offer.business.avatarUrl }}
                      className="h-10 w-10 rounded-full"
                    />
                  ) : (
                    <View className="h-10 w-10 items-center justify-center rounded-full bg-tint">
                      <Text className="font-semibold text-brand-text">
                        {offer.business.name.charAt(0).toUpperCase()}
                      </Text>
                    </View>
                  )}
                  <Text className="flex-1 font-semibold text-ink" numberOfLines={1}>
                    {offer.business.name}
                  </Text>
                </View>
                {badge ? (
                  <Text className="rounded-full bg-surface-2 px-2.5 py-1 text-[0.8125rem] text-muted">
                    {badge}
                  </Text>
                ) : null}
              </View>

              <Text className="mt-3 text-[1.5rem] font-semibold text-ink">
                {kr(offer.offer.price)}{' '}
                <Text className="text-[0.875rem] font-normal text-muted">
                  {vatLabel(offer.offer.vatIncluded)}
                </Text>
              </Text>
              {offer.offer.vatIncluded === false ? (
                <Text className="text-[0.8125rem] text-muted">≈ {kr(payable)} inkl. mva.</Text>
              ) : null}
              {comparisons(payable, project).map((note) => (
                <Text
                  key={note.text}
                  className={`text-[0.8125rem] ${note.good ? 'text-brand-text' : 'text-[#9A4B12]'}`}
                >
                  {note.text}
                </Text>
              ))}
              <Text className="mt-3 text-[0.8125rem] text-muted">
                Oppstart {date(offer.offer.startDate)}, ca. {offer.offer.durationDays}{' '}
                {offer.offer.durationDays === 1 ? 'dag' : 'dager'} · Gjelder til{' '}
                {date(offer.offer.validUntil)}
              </Text>
              <Text className="mt-3 text-[0.8125rem] font-medium text-muted">Inkludert</Text>
              <Text className="mt-1 text-[0.875rem] leading-5 text-ink">
                {offer.offer.includes}
              </Text>
              {offer.message ? (
                <Text className="mt-3 rounded-xl bg-surface-2 p-3 text-[0.8125rem] leading-5 text-muted">
                  {offer.message}
                </Text>
              ) : null}

              <View className="mt-4 gap-2">
                {canAccept ? (
                  <Button
                    label="Godta tilbudet"
                    disabled={acceptMutation.isPending}
                    onPress={() => setConfirming(offer)}
                  />
                ) : null}
                {offer.chatId ? (
                  <Button
                    variant="secondary"
                    label="Still spørsmål i chatten"
                    onPress={() => openChat(offer.chatId!)}
                  />
                ) : null}
              </View>
            </Card>
          );
        })
      )}

      <Text className="mt-4 rounded-2xl bg-surface-2 p-4 text-[0.8125rem] leading-5 text-muted">
        {AGREEMENT_NOTICE}
      </Text>

      <ConfirmDialog
        visible={confirming !== null}
        title="Godta tilbudet?"
        message={
          confirming
            ? `Du godtar tilbudet fra ${confirming.business.name} på ${kr(confirming.offer.price)} ${vatLabel(confirming.offer.vatIncluded)}${confirming.offer.vatIncluded === false ? ` (totalt med 25 % mva: ${kr(withVat(confirming.offer.price, false))})` : ''}. De andre bedriftene får beskjed om at prosjektet er tatt.`
            : undefined
        }
        confirmLabel="Godta tilbudet"
        pendingLabel="Godtar …"
        cancelLabel="Avbryt"
        isPending={acceptMutation.isPending}
        errorMessage={
          acceptMutation.isError
            ? errorText(acceptMutation.error, 'Kunne ikke godta tilbudet. Prøv igjen.')
            : null
        }
        onConfirm={() => confirming && acceptMutation.mutate(confirming._id)}
        onClose={() => {
          setConfirming(null);
          acceptMutation.reset();
        }}
      />
    </ScrollView>
  );
}
