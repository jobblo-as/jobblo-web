import React, { useMemo, useState } from 'react';
import {
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, Camera, Check, CheckCircle2, FileText, Star } from 'lucide-react-native';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useAuthStore } from '../../../../src/store/authStore';
import { useSafePayCheckout } from '../../../../src/hooks/useSafePayCheckout';
import {
  useApproveSafePayJobMutation,
  useCustomerChecklistMutation,
  useReviewPhotoUploadMutation,
} from '../../../../src/hooks/useApproval';
import { useDisputeByOrder } from '../../../../src/hooks/useDisputes';
import { isDisputeActive, isDisputeEligibleOrderStatus } from '../../../../src/types/Dispute';
import { ErrorState } from '../../../../src/components/ui/ErrorState';
import { Button } from '../../../../src/components/ui/Button';
import * as Haptics from 'expo-haptics';
import { SafePayProgressSteps } from '../../../../src/components/domain/SafePayProgressSteps';
import { TC, tc } from '../../../../src/theme/colors';
import { nok } from '../../../../src/utils/money';
import { ApprovalSkeleton } from '../../../../src/components/skeletons/ScreenSkeletons';
import { isPdfUrl, openDocument } from '../../../../src/utils/evidenceFile';

const STATUS: Record<string, { title: string; step: number; canApprove: boolean }> = {
  awaiting_payment: { title: 'Venter på betaling', step: 2, canApprove: false },
  paid: { title: 'har ikke startet jobben ennå', step: 3, canApprove: false },
  in_progress: { title: 'jobber med oppdraget nå', step: 3, canApprove: false },
  ready_for_review: { title: 'melder jobben som ferdig', step: 4, canApprove: true },
  completed: { title: 'Jobben er godkjent', step: 4, canApprove: false },
  disputed: { title: 'Oppdraget er under tvist', step: 4, canApprove: false },
  cancelled: { title: 'Oppdraget er kansellert', step: 2, canApprove: false },
};

const OPTIONAL_RATINGS = [
  { key: 'punctuality', label: 'Punktlighet' },
  { key: 'quality', label: 'Kvalitet' },
  { key: 'communication', label: 'Kommunikasjon' },
  { key: 'tidiness', label: 'Ryddighet' },
] as const;

type ReviewRatingKey = 'overall' | 'punctuality' | 'quality' | 'communication' | 'tidiness';
type ReviewRatings = Record<ReviewRatingKey, number>;
type Photo = { uri: string; name: string; type: string; size?: number };
type ApprovalResult = { title: string; message: string; warning?: boolean; providerNet?: number };
const REVIEW_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_REVIEW_PHOTO_SIZE = 8 * 1024 * 1024;

function emptyRatings(): ReviewRatings {
  return { overall: 0, punctuality: 0, quality: 0, communication: 0, tidiness: 0 };
}
function idOf(value: unknown) {
  return typeof value === 'object' && value && '_id' in value && typeof value._id === 'string'
    ? value._id
    : null;
}
function errorText(error: unknown) {
  if (typeof error === 'object' && error && 'response' in error) {
    const data = (error.response as { data?: { error?: string; message?: string } }).data;
    return data?.error ?? data?.message;
  }
  return undefined;
}
function toPayloadRatings(ratings: ReviewRatings): {
  overall: number;
  punctuality?: number;
  quality?: number;
  communication?: number;
  tidiness?: number;
} {
  const payload: {
    overall: number;
    punctuality?: number;
    quality?: number;
    communication?: number;
    tidiness?: number;
  } = { overall: ratings.overall };
  if (ratings.punctuality > 0) payload.punctuality = ratings.punctuality;
  if (ratings.quality > 0) payload.quality = ratings.quality;
  if (ratings.communication > 0) payload.communication = ratings.communication;
  if (ratings.tidiness > 0) payload.tidiness = ratings.tidiness;
  return payload;
}
function Stars({
  value,
  onChange,
  label,
  size = 26,
}: {
  value: number;
  onChange: (value: number) => void;
  label?: string;
  size?: number;
}) {
  return (
    <View>
      {label ? <Text className="mb-2 text-[0.8125rem] font-medium text-muted">{label}</Text> : null}
      <View className="flex-row gap-1">
        {[1, 2, 3, 4, 5].map((star) => (
          <Pressable
            key={star}
            onPress={() => onChange(star)}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={`${label ?? 'Vurdering'}: ${star} av 5`}
          >
            <Star
              size={size}
              color={star <= value ? '#D6A23C' : tc('#9B9E96', 'subtle')}
              fill={star <= value ? '#D6A23C' : 'none'}
            />
          </Pressable>
        ))}
      </View>
    </View>
  );
}
function Action({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      className={['rounded-full bg-brand px-5 py-3', disabled ? 'opacity-50' : ''].join(' ')}
    >
      <Text className="text-center font-semibold text-white">{label}</Text>
    </Pressable>
  );
}

export default function SafePayApprovalScreen() {
  const router = useRouter();
  const rawId = useLocalSearchParams<{ orderId: string | string[] }>().orderId;
  const orderId = Array.isArray(rawId) ? rawId[0] : rawId;
  const user = useAuthStore((state) => state.user);
  const query = useSafePayCheckout(orderId ?? '');
  const checklistMutation = useCustomerChecklistMutation(orderId ?? '');
  const approveMutation = useApproveSafePayJobMutation(orderId ?? '');
  const photoMutation = useReviewPhotoUploadMutation(orderId ?? '');
  const disputeQuery = useDisputeByOrder(orderId ?? '');
  const dispute = disputeQuery.data;
  // Until the dispute is known, nothing is said about it: a running dispute used to read
  // "avgjort" (settled) and offer «Åpne tvist» while its query loaded or failed.
  const disputeUnknown = disputeQuery.isLoading || disputeQuery.isError;
  // Matches the backend's own definition of a blocking dispute (anything not
  // resolved/closed/cancelled), so a settled dispute no longer locks approval forever.
  const activeDispute = isDisputeActive(dispute?.status);
  const hasDispute = !!dispute;
  const [ratings, setRatings] = useState<ReviewRatings>(emptyRatings());
  const [comment, setComment] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [photoUrls, setPhotoUrls] = useState<string[]>([]);
  const [recommendWorker, setRecommendWorker] = useState(false);
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [approvalResult, setApprovalResult] = useState<ApprovalResult | null>(null);

  if (query.isLoading)
    return (
      <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
        <ApprovalSkeleton />
      </SafeAreaView>
    );
  if (query.isError || !query.data?.order)
    return (
      <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
        <ErrorState
          title="Kunne ikke laste oppdraget"
          message="Sjekk internettforbindelsen din og prøv igjen."
          actionLabel="Prøv igjen"
          onAction={() => void query.refetch()}
        />
      </SafeAreaView>
    );

  const { order, calculation } = query.data;
  const currentUserId = idOf(user);
  const isCustomer = !!currentUserId && currentUserId === idOf(order.customerId);
  const status = STATUS[order.status] ?? {
    title: 'Status kan ikke godkjennes ennå',
    step: 2,
    canApprove: false,
  };
  const completed = order.status === 'completed';
  const canEditChecklist =
    !activeDispute && ['paid', 'in_progress', 'ready_for_review'].includes(order.status);
  const canApprove =
    isCustomer &&
    order.status === 'ready_for_review' &&
    order.paymentStatus === 'paid' &&
    !activeDispute;
  const providerName = `${order.providerId?.name ?? ''} ${order.providerId?.lastName ?? ''}`.trim();
  const providerInitials = providerName
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
  // "melder jobben som ferdig" read as a sentence without a subject: lead with who it is.
  const statusLine = /^[a-zæøå]/.test(status.title)
    ? `${order.providerId?.name ?? 'Oppdragstakeren'} ${status.title}`
    : status.title;
  const beforeImages = order.beforeImages ?? [];
  const afterImages = order.afterImages ?? [];
  const hasAnyEvidence =
    Boolean(order.completionNote?.trim()) || beforeImages.length > 0 || afterImages.length > 0;

  if (!isCustomer) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 justify-center bg-page px-4">
        <View className="rounded-3xl bg-surface p-8">
          <Text className="text-center text-lg font-semibold text-ink">Ikke tilgang</Text>
          <Text className="mt-2 text-center text-sm text-muted">
            Kun oppdragsgiver kan godkjenne en jobb og frigi betalingen.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const choosePhotos = async () => {
    const remaining = 6 - photoUrls.length - photos.length;
    if (remaining <= 0) {
      Alert.alert('Maks antall bilder nådd', 'Du kan laste opp maksimalt 6 bilder.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: remaining,
      quality: 0.85,
    });
    if (!result.canceled) {
      const unsupported = result.assets.find(
        (asset) => !REVIEW_PHOTO_TYPES.includes(asset.mimeType ?? 'image/jpeg')
      );
      if (unsupported) {
        Alert.alert('Bildetype støttes ikke', 'Tillatte bilder er JPEG, PNG og WebP.');
        return;
      }
      setPhotos((current) => [
        ...current,
        ...result.assets.slice(0, remaining).map((asset, index) => ({
          uri: asset.uri,
          name: asset.fileName ?? `review-${Date.now()}-${index}.jpg`,
          type: asset.mimeType ?? 'image/jpeg',
          size: asset.fileSize,
        })),
      ]);
    }
  };
  const uploadPhotos = () => {
    const oversized = photos.some(
      (photo) => photo.size != null && photo.size > MAX_REVIEW_PHOTO_SIZE
    );
    if (oversized) {
      Alert.alert('Bildet er for stort', 'Hvert bilde kan være maksimalt 8 MB.');
      return;
    }
    photoMutation.mutate(photos, {
      onSuccess: (result) => {
        setPhotoUrls((current) => [...current, ...result.urls].slice(0, 6));
        setPhotos([]);
      },
      onError: (error) => Alert.alert('Bildeopplasting feilet', errorText(error) ?? 'Prøv igjen.'),
    });
  };
  const submit = () => {
    const payloadRatings = toPayloadRatings(ratings);
    approveMutation.mutate(
      {
        orderId: orderId ?? '',
        ratings: payloadRatings,
        comment: comment.slice(0, 1000),
        photos: photoUrls,
        recommendWorker,
      },
      {
        onSuccess: async (result) => {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
            () => undefined
          );
          await query.refetch();
          setApprovalResult(
            result.payoutWarning
              ? {
                  title: 'Godkjent — men utbetalingen stoppet',
                  message: result.payoutWarning,
                  warning: true,
                }
              : {
                  title: 'Jobben er godkjent',
                  message: `Oppdraget er fullført og ${nok(calculation, 'providerNet').toLocaleString('nb-NO')} kr er tilgjengelig for utfører.`,
                  providerNet: nok(calculation, 'providerNet'),
                }
          );
        },
        onError: async (error) => {
          const refetched = await query.refetch();
          const nextStatus = refetched.data?.order?.status;
          if (nextStatus === 'completed') {
            setApprovalResult({
              title: 'Jobben er godkjent',
              message: 'Oppdraget ble fullført av serveren. Du kan se oppsummeringen nedenfor.',
            });
            return;
          }
          Alert.alert(
            'Godkjenning feilet',
            errorText(error) ?? 'Sjekk ordrestatus før du prøver igjen.'
          );
        },
      }
    );
  };
  const approve = () => {
    if (!canApprove || completed) return;
    if (!ratings.overall)
      return Alert.alert('Vurdering mangler', 'Vennligst gi en helhetlig vurdering (1-5 stjerner)');
    if (
      (order.checklist ?? []).length > 0 &&
      !(order.checklist ?? []).every((item) => item.checked)
    ) {
      return Alert.alert(
        'Sjekkliste',
        'Merk av alle sjekklist punktene, eller bekreft at du vil hoppe over sjekklisten.',
        [{ text: 'Avbryt' }, { text: 'Hopp over', onPress: submit }]
      );
    }
    submit();
  };

  if (approvalResult) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 32 }}>
          <Pressable onPress={() => router.back()} className="mb-5 flex-row items-center gap-2">
            <ArrowLeft size={16} color={tc('#63665F', 'muted')} />
            <Text className="text-sm text-muted">Tilbake</Text>
          </Pressable>
          <View className="rounded-3xl bg-surface p-6">
            <View className="mb-4 h-12 w-12 items-center justify-center rounded-full bg-tint">
              <CheckCircle2 size={22} color={TC.brandText} />
            </View>
            <Text className="text-center text-[1.5rem] font-bold text-ink">
              {approvalResult.title}
            </Text>
            <Text className="mt-3 text-center text-[0.875rem] leading-relaxed text-muted">
              {approvalResult.message}
            </Text>
            {approvalResult.warning ? (
              <View className="mt-4 rounded-2xl bg-surface-2 p-4">
                <Text className="text-center text-[0.8125rem] font-semibold text-[#122A1C] dark:text-brand-text">
                  Ikke utbetalt ennå
                </Text>
                <Text className="mt-2 text-center text-[0.8125rem] text-muted">
                  Utbetalingen stoppet, men oppdraget er godkjent og vi holder beløpet trygt.
                </Text>
              </View>
            ) : null}
            <View className="mt-6 gap-3">
              <Action
                label="Mine oppdrag"
                onPress={() =>
                  router.push({
                    pathname: '/(app)/my-applications',
                    params: { tab: 'mine-sokere' },
                  })
                }
              />
              <Action label="Tilbake til forsiden" onPress={() => router.push('/(app)')} />
            </View>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 32 }}>
        <Pressable onPress={() => router.back()} className="mb-5 flex-row items-center gap-2">
          <ArrowLeft size={16} color={tc('#63665F', 'muted')} />
          <Text className="text-sm text-muted">Tilbake</Text>
        </Pressable>
        <SafePayProgressSteps
          currentStep={status.step}
          orderId={orderId}
          serviceId={order.serviceId?._id}
        />
        <View className="mb-4 rounded-2xl bg-surface p-5">
          <View className="flex-row items-center gap-3">
            <View className="h-12 w-12 items-center justify-center rounded-full bg-tint">
              <Text className="font-bold text-brand-text">{providerInitials || '?'}</Text>
            </View>
            <View className="min-w-0 flex-1">
              <Text className="text-[0.8125rem] font-medium text-muted">Oppdragstaker</Text>
              <Text className="text-[1rem] font-bold text-ink" numberOfLines={1}>
                {providerName || 'Oppdragstaker'}
              </Text>
              <Text className="text-[0.8125rem] text-muted">
                {order.providerId?.averageRating
                  ? `★ ${order.providerId.averageRating.toFixed(1)} av 5`
                  : 'Ingen vurderinger enda'}
              </Text>
            </View>
          </View>
          <View className="mt-4 flex-row items-start gap-3 rounded-xl bg-tint p-4">
            <CheckCircle2 size={18} color={TC.brandText} />
            <View className="min-w-0 flex-1">
              <Text className="font-bold text-brand-text">{statusLine}</Text>
              <Text className="mt-0.5 text-[0.8125rem] text-muted" numberOfLines={2}>
                {order.serviceId?.title ?? 'Oppdrag'}
              </Text>
            </View>
          </View>
        </View>

        <View className="mb-4 rounded-2xl bg-surface p-5">
          <View className="flex-row items-center gap-2">
            <Camera size={17} color={TC.brandText} />
            <Text className="font-semibold text-ink">Arbeidsbevis</Text>
          </View>
          {hasAnyEvidence ? (
            <View className="mt-4 gap-4">
              {order.completionNote?.trim() ? (
                <View className="rounded-xl bg-surface-2 p-4">
                  <Text className="mb-2 text-[0.8125rem] font-semibold uppercase tracking-[0.12em] text-muted">
                    Ferdigstillingsnotat fra utfører
                  </Text>
                  <Text className="text-sm leading-relaxed text-muted">{order.completionNote}</Text>
                </View>
              ) : null}

              {beforeImages.length > 0 ? (
                <View>
                  <Text className="mb-2 text-[0.8125rem] font-semibold uppercase tracking-[0.12em] text-muted">
                    Før arbeid
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    {beforeImages.map((asset, index) => (
                      <Pressable
                        key={`before-${index}`}
                        onPress={() =>
                          isPdfUrl(asset) ? void openDocument(asset) : setSelectedImage(asset)
                        }
                        className="h-24 w-[31%] overflow-hidden rounded-xl bg-surface-2"
                      >
                        {isPdfUrl(asset) ? (
                          <View className="h-full w-full items-center justify-center bg-tint">
                            <FileText size={24} color={TC.brandText} />
                            <Text className="mt-1 text-[0.8125rem] text-brand-text">
                              PDF #{index + 1}
                            </Text>
                          </View>
                        ) : (
                          <Image
                            source={{ uri: asset }}
                            className="h-full w-full"
                            resizeMode="cover"
                          />
                        )}
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}

              {afterImages.length > 0 ? (
                <View>
                  <Text className="mb-2 text-[0.8125rem] font-semibold uppercase tracking-[0.12em] text-muted">
                    Etter arbeid
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    {afterImages.map((asset, index) => (
                      <Pressable
                        key={`after-${index}`}
                        onPress={() =>
                          isPdfUrl(asset) ? void openDocument(asset) : setSelectedImage(asset)
                        }
                        className="h-24 w-[31%] overflow-hidden rounded-xl bg-surface-2"
                      >
                        {isPdfUrl(asset) ? (
                          <View className="h-full w-full items-center justify-center bg-tint">
                            <FileText size={24} color={TC.brandText} />
                            <Text className="mt-1 text-[0.8125rem] text-brand-text">
                              PDF #{index + 1}
                            </Text>
                          </View>
                        ) : (
                          <Image
                            source={{ uri: asset }}
                            className="h-full w-full"
                            resizeMode="cover"
                          />
                        )}
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
            </View>
          ) : (
            <View className="mt-4 rounded-xl border border-dashed border-line-strong bg-surface-2 p-6">
              <Text className="text-center text-[0.9375rem] font-semibold text-ink">
                Ingen arbeidsbevis lastet opp
              </Text>
              <Text className="mt-2 text-center text-[0.8125rem] leading-relaxed text-muted">
                {order.status === 'ready_for_review'
                  ? 'Utfører har ikke lastet opp bilder eller dokumentasjon. Du kan fortsatt godkjenne jobben hvis alt er i orden, eller åpne en tvist hvis du forventet bevis.'
                  : 'Utfører har ikke lastet opp bilder eller dokumentasjon ennå.'}
              </Text>
            </View>
          )}
        </View>

        {order.checklist?.length ? (
          <View className="mb-4 rounded-2xl bg-surface p-5">
            <Text className="mb-3 font-semibold text-ink">Sjekkliste</Text>
            {order.checklist.map((item) => (
              <Pressable
                key={item.id}
                disabled={!canEditChecklist || checklistMutation.isPending}
                onPress={() =>
                  checklistMutation.mutate(
                    { itemId: item.id, checked: !item.checked },
                    {
                      onError: async (error) => {
                        await query.refetch();
                        const code = (error as { response?: { data?: { code?: string } } })
                          ?.response?.data?.code;
                        Alert.alert(
                          'Sjekklisten kan ikke endres',
                          code === 'checklist_locked_by_dispute'
                            ? 'Sjekklisten er låst mens tvisten behandles.'
                            : 'Sjekklisten kan ikke endres for dette oppdraget nå.'
                        );
                      },
                    }
                  )
                }
                className={[
                  'mb-2 flex-row items-center gap-3 rounded-xl p-3',
                  canEditChecklist ? 'bg-surface-2' : 'bg-surface-2 opacity-60',
                ].join(' ')}
              >
                <View
                  className={[
                    'h-5 w-5 rounded border',
                    item.checked ? 'border-brand-text bg-brand' : 'border-line-strong bg-surface',
                  ].join(' ')}
                >
                  {item.checked ? <Check size={14} color="#FFFFFF" /> : null}
                </View>
                <Text className="flex-1 text-sm text-ink">{item.text}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        {!completed ? (
          <View className="mb-4 rounded-2xl bg-surface p-5">
            <Text className="font-semibold text-ink">Vurdering</Text>
            <Text className="mt-0.5 text-[0.8125rem] text-muted">
              Hjelper andre å velge riktig oppdragstaker.
            </Text>
            <View className="mt-4 items-center rounded-xl bg-surface-2 py-4">
              <Text className="mb-2 text-[0.8125rem] font-medium text-muted">
                Helhetlig opplevelse
              </Text>
              <Stars
                value={ratings.overall}
                onChange={(value) => setRatings((current) => ({ ...current, overall: value }))}
                size={34}
              />
            </View>

            <Text className="mb-1 mt-4 text-[0.8125rem] font-medium text-muted">Valgfritt</Text>
            <View className="rounded-xl border border-line">
              {OPTIONAL_RATINGS.map((story, index) => (
                <View
                  key={story.key}
                  className={`flex-row items-center justify-between px-3 py-2.5 ${index ? 'border-t border-line' : ''}`}
                >
                  <Text className="text-[0.875rem] text-ink">{story.label}</Text>
                  <Stars
                    value={ratings[story.key]}
                    onChange={(value) =>
                      setRatings((current) => ({ ...current, [story.key]: value }))
                    }
                    size={20}
                  />
                </View>
              ))}
            </View>

            <TextInput
              value={comment}
              onChangeText={(value) => setComment(value.slice(0, 1000))}
              placeholder="Fortell hvordan det gikk (valgfritt)"
              placeholderTextColor={TC.placeholder}
              multiline
              className="mt-4 min-h-[88px] rounded-xl border border-line bg-surface p-3 text-[0.875rem] text-ink"
              style={{ textAlignVertical: 'top' }}
            />
            <Text className="mt-1 text-right text-[0.8125rem] text-muted">
              {comment.length}/1000
            </Text>
            <View className="mt-2 flex-row flex-wrap gap-2">
              <Button
                label="Legg til bilder"
                onPress={() => void choosePhotos()}
                small
                variant="secondary"
                icon={<Camera size={15} color={TC.ink} />}
              />
              {photos.length ? (
                <Button
                  label="Last opp bilder"
                  onPress={uploadPhotos}
                  disabled={photoMutation.isPending}
                  loading={photoMutation.isPending}
                  small
                />
              ) : null}
            </View>
            <View className="mt-4 flex-row items-center justify-between rounded-xl bg-surface-2 p-3">
              <Text className="text-sm font-medium text-ink">Anbefal denne arbeidstaker</Text>
              <Switch value={recommendWorker} onValueChange={setRecommendWorker} />
            </View>
          </View>
        ) : null}

        {/* Reuses the single `canApprove` above instead of re-deriving the gate. Identical by
            construction: `status.canApprove` is true only for `ready_for_review`, and `isCustomer`
            is already enforced by the access wall — so this weakens nothing. */}
        {canApprove && !completed ? (
          <Action
            label={
              approveMutation.isPending
                ? 'Godkjenner...'
                : `Godkjenn jobb og utbetal ${nok(calculation, 'providerNet').toLocaleString('nb-NO')} kr`
            }
            onPress={approve}
            disabled={approveMutation.isPending}
          />
        ) : null}
        {/* The CTA used to vanish with no explanation whenever the gate failed. */}
        {!canApprove && !completed && !activeDispute ? (
          <Text className="rounded-2xl bg-surface-2 p-4 text-center text-[0.8125rem] leading-relaxed text-muted">
            {/* Ended orders get their own words: a cancelled or refunded order read "Betalingen
                er ikke bekreftet ennå", and a settled dispute "så snart utføreren har meldt…". */}
            {order.status === 'cancelled'
              ? 'Oppdraget er kansellert. Det er ingenting å godkjenne.'
              : order.status === 'disputed'
                ? disputeQuery.isLoading
                  ? 'Henter tvisten…'
                  : disputeQuery.isError
                    ? 'Kunne ikke hente tvisten. Trykk «Prøv igjen».'
                    : 'Oppdraget er avgjort i en tvist. Godkjenning skjer ikke her.'
                : order.paymentStatus !== 'paid'
                  ? 'Betalingen er ikke bekreftet ennå. Godkjenning og utbetaling åpnes så snart SafePay har mottatt beløpet.'
                  : 'Du kan godkjenne og utbetale så snart utføreren har meldt jobben som ferdig — vi varsler deg.'}
          </Text>
        ) : null}
        {disputeQuery.isError && order.status === 'disputed' ? (
          <Pressable
            onPress={() => void disputeQuery.refetch()}
            accessibilityRole="button"
            className="mt-2 rounded-full border border-line px-4 py-3"
          >
            <Text className="text-center text-[0.8125rem] font-semibold text-ink">Prøv igjen</Text>
          </Pressable>
        ) : null}
        {completed ? (
          <View className="rounded-2xl bg-brand-deep p-5">
            <Text className="text-center font-bold text-white">Jobb allerede godkjent!</Text>
          </View>
        ) : null}
        {activeDispute ? (
          <Text className="mt-4 rounded-xl bg-danger-tint p-4 text-center text-sm font-semibold text-danger">
            Tvist pågår — godkjenning og utbetaling er låst.
          </Text>
        ) : null}
        {hasDispute ? (
          <Pressable
            onPress={() =>
              router.push({
                pathname: '/(app)/disputes/order/[orderId]',
                params: { orderId: orderId ?? '' },
              })
            }
            className="mt-2 rounded-full border border-danger px-4 py-3"
          >
            <Text className="text-center text-[0.8125rem] font-semibold text-danger">Se tvist</Text>
          </Pressable>
        ) : null}
        {/* Only a running dispute blocks a new one (the server's rule): after a settled one
            (e.g. no_action, the work goes on) the customer was locked out for good. */}
        {!activeDispute &&
        !disputeUnknown &&
        isDisputeEligibleOrderStatus(order.status, order.paymentMethod) ? (
          <Pressable
            onPress={() =>
              router.push({
                pathname: '/(app)/disputes/create',
                params: { orderId: orderId ?? '' },
              })
            }
            className="mt-4 rounded-full border border-danger px-4 py-3"
          >
            <Text className="text-center text-[0.8125rem] font-semibold text-danger">
              Noe gikk galt? Åpne tvist
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>

      <Modal
        visible={!!selectedImage}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedImage(null)}
      >
        <Pressable
          className="flex-1 items-center justify-center bg-black/80 p-4"
          onPress={() => setSelectedImage(null)}
        >
          <Pressable className="w-full items-center justify-center" onPress={() => undefined}>
            {selectedImage ? (
              <Image
                source={{ uri: selectedImage }}
                className="h-[70%] w-full rounded-2xl"
                resizeMode="contain"
              />
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}
