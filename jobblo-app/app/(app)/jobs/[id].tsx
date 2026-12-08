import React from 'react';
import {
  View,
  Text,
  ScrollView,
  Image,
  TouchableOpacity,
  Pressable,
  Share,
  FlatList,
  Linking,
  Platform,
  Animated,
  useWindowDimensions,
} from 'react-native';
import { GlassButton } from '../../../src/components/ui/GlassButton';
import { jobPoint } from '../../../src/utils/jobPoint';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { setStatusBarStyle } from 'expo-status-bar';
import {
  useFocusEffect,
  useIsFocused,
  useLocalSearchParams,
  useRouter,
  type ErrorBoundaryProps,
} from 'expo-router';
import {
  ArrowLeft,
  Heart,
  BadgeCheck,
  ChevronRight,
  Flag,
  ImagePlus,
  MapPin,
  MessageCircle,
  ShieldCheck,
  Share2,
  Star,
  Zap,
} from 'lucide-react-native';
import { useQuery } from '@tanstack/react-query';
import { useJobDetails } from '../../../src/hooks/useJobDetails';
import { usePlans } from '../../../src/hooks/useMembership';
import { getContactEntitlements } from '../../../src/services/plans.service';
import { queryKeys } from '../../../src/queryKeys';
import { contactUsage } from '../../../src/utils/contactUsage';
import { useApplyMutation } from '../../../src/hooks/useApplyMutation';
import { useConnectStatus } from '../../../src/hooks/usePayout';
import { useMyJobRequests } from '../../../src/hooks/useMyApplications';
import { useIsServiceSaved } from '../../../src/hooks/useFavoriteLists';
import { useAuthStore } from '../../../src/store/authStore';
import { ErrorState } from '../../../src/components/ui/ErrorState';
import { EmptyState } from '../../../src/components/ui/EmptyState';
import { ApplyModal } from '../../../src/components/domain/ApplyModal';
import { ContactLimitSheet } from '../../../src/components/domain/ContactLimitSheet';
import { contactLimitFrom, type ContactLimit } from '../../../src/utils/contactLimit';
import { SaveToListSheet } from '../../../src/components/domain/SaveToListSheet';
import { ReportJobSheet } from '../../../src/components/domain/ReportJobSheet';
import { JobAreaMap } from '../../../src/components/domain/JobAreaMap';
import { SimilarJobs } from '../../../src/components/domain/SimilarJobs';
import { appliedJobIdsOf } from '../../../src/utils/similarJobs';
import { ImageViewer } from '../../../src/components/ui/ImageViewer';
import { JobTextCover } from '../../../src/components/JobTextCover';
import { applyBlockReason } from '../../../src/utils/applyBlock';
import { serviceStatusLabel } from '../../../src/components/domain/ServiceStatusBadge';
import { EQUIPMENT_LABELS, type Job } from '../../../src/types/Jobs';
import type { CreateJobRequestPayload } from '../../../src/types/Application';
import { JobDetailSkeleton } from '../../../src/components/skeletons/ScreenSkeletons';
import { TC, tc } from '../../../src/theme/colors';

function formatDate(value?: string, withTime = false) {
  if (!value) return 'Ikke angitt';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Ikke angitt';

  return date.toLocaleDateString('nb-NO', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}

function formatDuration(duration?: Job['duration']) {
  if (!duration?.value) return null;
  const unit =
    duration.unit === 'minutes' ? 'minutter' : duration.unit === 'days' ? 'dager' : 'timer';
  return `${duration.value} ${unit}`;
}

/** "3. nov. – 5. nov.", or "Fra 3. nov. · fleksibel" without an end date. */
function formatWhen(from?: string, to?: string) {
  if (!from) return null;
  return to ? `${formatDate(from)} – ${formatDate(to)}` : `Fra ${formatDate(from)} · fleksibel`;
}

/** Round white button floating over the listing photo (FINN style). */
/** The fixed buttons sit 8 px under the notch (6 px + a 44 px row, like Hjem's sticky header). */
const HEADER_TOP = 6;
const HEADER_ROW = 44;
const HEADER_HEIGHT = HEADER_TOP + HEADER_ROW + 10;

/** FINN's key facts: label left in grey, value next to it, one row per fact. */
function Fact({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <View className="flex-row py-1.5">
      <Text className="w-[38%] text-[0.9375rem] text-muted">{label}</Text>
      <Text className="flex-1 text-[0.9375rem] text-ink">{value}</Text>
    </View>
  );
}

/** A flat page section (FINN: heading + content on the page, no card), divided by a hairline. */
function Section({
  title,
  children,
  divider = true,
}: {
  title?: string;
  children: React.ReactNode;
  divider?: boolean;
}) {
  return (
    <View className={`px-4 py-6 ${divider ? 'border-t border-line-soft' : ''}`}>
      {title ? (
        <Text className="mb-3 text-[1.25rem] font-bold tracking-[-0.01em] text-ink">{title}</Text>
      ) : null}
      {children}
    </View>
  );
}

/**
 * Expo Router's per-route boundary: a render error on this page shows what went wrong (and lets
 * the user retry or go back) instead of a blank or red screen, and logs it for the console.
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const router = useRouter();
  React.useEffect(() => {
    console.error('[job page] render error:', error);
  }, [error]);
  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
      <ErrorState
        title="Kunne ikke vise oppdraget"
        message={`Noe gikk galt på siden.\n\n${error?.message ?? ''}`}
        actionLabel="Prøv igjen"
        onAction={() => void retry()}
      />
      <BackLink onPress={() => goBack(router)} />
    </SafeAreaView>
  );
}

/**
 * Back, or Hjem when there is nothing to go back to (the page opened straight from a
 * jobblo://jobs/<id> link, where back used to do nothing).
 */
function goBack(router: ReturnType<typeof useRouter>) {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/** A 404 from the API: the job is gone or not public, not a network problem. */
function isNotFound(error: unknown) {
  return (error as { response?: { status?: number } } | null)?.response?.status === 404;
}

/** "Tilbake" under an error or empty page, which has no header of its own. */
function BackLink({ onPress }: { onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" className="mb-8 items-center py-3">
      <Text className="text-[0.9375rem] font-semibold text-brand-text">Tilbake</Text>
    </Pressable>
  );
}

/**
 * Job page laid out like FINN's listing page (client spec, "FINN listing detail page"): photos →
 * "Legg til favoritt" → title → price with the safe-payment badge → main button → safe-payment
 * box → key facts → description → job owner card → area → "Om annonsen" → breadcrumb.
 * "Kjøp nå" is "Søk på oppdraget", "Fiks ferdig" is SafePay, the seller card is the job owner.
 */
export default function JobDetailsRoute() {
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  // The jobs stack keeps one job screen and reuses it for the next job (jobs/_layout.tsx), so a
  // new id gets a fresh page: no scroll position, photo index or open sheet from the last job.
  return <JobDetailsScreen key={id} />;
}

function JobDetailsScreen() {
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const router = useRouter();
  const { user, isAuthenticated } = useAuthStore();
  const { data: job, isLoading, isError, error, refetch } = useJobDetails(id ?? '');
  // The owner's "Betal trygt med SafePay" choice (on unless they chose direct payment).
  const jobUsesSafePay = job?.safePayPreferred !== false;
  const requestsQuery = useMyJobRequests(isAuthenticated && !!id);
  const connectStatusQuery = useConnectStatus(isAuthenticated);
  useFocusEffect(
    React.useCallback(() => {
      if (isAuthenticated) void connectStatusQuery.refetch();
    }, [connectStatusQuery.refetch, isAuthenticated])
  );
  /** Scrolled past the photos: the page colour goes behind the status bar. */
  const [pastPhoto, setPastPhoto] = React.useState(false);
  // The status-bar strip fades in and out, like Hjem's.
  const barFade = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    Animated.timing(barFade, {
      toValue: pastPhoto ? 1 : 0,
      duration: 180,
      useNativeDriver: true,
    }).start();
  }, [barFade, pastPhoto]);
  const isFocused = useIsFocused();
  // Light status-bar icons over the dark photo area; the theme's own once the header turns solid.
  React.useEffect(() => {
    if (!isFocused) return;
    setStatusBarStyle(pastPhoto ? 'auto' : 'light');
    return () => setStatusBarStyle('auto');
  }, [isFocused, pastPhoto]);
  const [isApplyModalOpen, setIsApplyModalOpen] = React.useState(false);
  const [applyError, setApplyError] = React.useState<string | null>(null);
  // No contacts left / business without a plan: a sheet with the way forward, not an error line.
  const [contactLimit, setContactLimit] = React.useState<ContactLimit | null>(null);
  // The application to send again once an extra contact is paid.
  const lastApplyMessage = React.useRef<string>('');
  const lastWantsSafePay = React.useRef(false);
  const [saveSheetVisible, setSaveSheetVisible] = React.useState(false);
  const [reportVisible, setReportVisible] = React.useState(false);
  const [activeImage, setActiveImage] = React.useState(0);
  const [viewerIndex, setViewerIndex] = React.useState<number | null>(null);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { isSaved, isLoading: savedLoading } = useIsServiceSaved(id ?? '');

  // "Kontakter denne perioden", as on the web's job page.
  const currentUserId = user ? String((user as any)._id ?? (user as any).id ?? '') : '';
  const entitlementsQuery = useQuery({
    queryKey: queryKeys.subscription.entitlements(currentUserId),
    queryFn: getContactEntitlements,
    enabled: isAuthenticated,
    retry: false,
  });
  const { data: plans } = usePlans();
  const accountPlanType = (user as any)?.role === 'company' ? 'business' : 'private';
  const usage = isAuthenticated
    ? contactUsage({
        entitlements: entitlementsQuery.data,
        errorCode: (entitlementsQuery.error as any)?.response?.data?.code,
        planFreeContacts: plans?.find(
          (plan) =>
            plan.name === ((user as any)?.subscription || 'Standard') &&
            plan.type === accountPlanType
        )?.entitlements?.freeContact,
        monthlyUsage: (user as any)?.monthlyContactUsage,
      })
    : null;

  /** Shown under the button after a successful application (the modal just closed before). */
  const [justApplied, setJustApplied] = React.useState(false);
  const { mutate: applyToJob, isPending: isApplyLoading } = useApplyMutation({
    onSuccess: () => {
      setIsApplyModalOpen(false);
      setApplyError(null);
      setJustApplied(true);
      void entitlementsQuery.refetch();
    },
    onError: (error: any) => {
      const errorData = error.response?.data;
      const limit = contactLimitFrom(error.response?.status, errorData);
      if (limit) {
        setIsApplyModalOpen(false);
        setContactLimit(limit);
        return;
      }
      let errorMessage = 'Kunne ikke sende forespørsel. Prøv igjen senere.';

      if (error.response?.status === 403 && errorData?.isDelayed) {
        const minutesLeft = Math.ceil(
          (new Date(errorData.unlockAt).getTime() - Date.now()) / 60000
        );
        errorMessage = `Du må vente ${minutesLeft} minutter før du kan søke på nytt.`;
      } else if (errorData?.code === 'STRIPE_CONNECT_REQUIRED') {
        void connectStatusQuery.refetch();
        errorMessage =
          'Du må fullføre og verifisere Stripe Connect-kontoen din før du kan sende forespørsler eller starte oppdrag.';
      } else if (errorData?.error) {
        errorMessage = String(errorData.error);
      } else if (errorData?.message) {
        errorMessage = String(errorData.message);
      } else if (error.message) {
        errorMessage = String(error.message);
      }

      setApplyError(errorMessage);
    },
  });

  const poster = typeof job?.userId === 'object' && job.userId ? job.userId : null;
  const isOwner =
    !!poster &&
    !!user &&
    String((user as any)._id ?? (user as any).id) === String(poster._id ?? '');
  // My requests on this job: an accepted one wins over a pending one (both block a new one).
  const myRequestStatuses = new Set(
    (requestsQuery.data ?? [])
      .filter((request) => {
        const serviceId =
          typeof request.serviceId === 'object' ? request.serviceId?._id : request.serviceId;
        const customerId =
          typeof request.customerId === 'object' ? request.customerId?._id : request.customerId;
        if (!serviceId || !customerId) return false;
        return String(serviceId) === String(id) && String(customerId) === currentUserId;
      })
      .map((request) => request.status)
  );
  const blockReason = applyBlockReason(
    job,
    myRequestStatuses.has('accepted')
      ? 'accepted'
      : myRequestStatuses.has('pending')
        ? 'pending'
        : null
  );
  const imageList = Array.isArray(job?.images) && job.images.length > 0 ? job.images : [];

  // A renovation project takes offers (renovation PDF section 10).
  const isRenovation = Boolean(job?.renovation);
  const primaryCtaLabel = !isAuthenticated
    ? isRenovation
      ? 'Logg inn for å sende tilbud'
      : 'Logg inn for å søke'
    : (blockReason ?? (isRenovation ? 'Send tilbud' : 'Søk på oppdraget'));
  const primaryDisabled = isAuthenticated && !!blockReason;

  const handleShare = async () => {
    if (!job) return;
    const url = `https://jobblo.no/jobs/${id}`;
    const message = `${job.title}\n\n${url}`;
    await Share.share({ message, url });
  };

  const requireLogin = (then: () => void) => {
    if (!isAuthenticated) {
      router.push('/(auth)/login');
      return;
    }
    then();
  };

  const handlePrimaryAction = () =>
    requireLogin(() => {
      if (isOwner || blockReason) return;
      setApplyError(null);
      setIsApplyModalOpen(true);
    });

  const handleApplySubmit = (payload: CreateJobRequestPayload) => {
    // Payout set-up is needed only when SafePay may be used (owner's choice or the applicant's).
    if (
      (jobUsesSafePay || payload.providerWantsSafePay) &&
      connectStatusQuery.data?.payoutReady !== true
    )
      return;
    lastApplyMessage.current = payload.message ?? '';
    lastWantsSafePay.current = payload.providerWantsSafePay === true;
    applyToJob({
      serviceId: id ?? '',
      message: payload.message,
      providerWantsSafePay: payload.providerWantsSafePay,
      ...(payload.offer && { offer: payload.offer }),
    });
  };

  if (isLoading) {
    return (
      <SafeAreaView edges={['left', 'right']} className="flex-1 bg-page">
        <JobDetailSkeleton />
      </SafeAreaView>
    );
  }

  // The API answers 404 for a job that is gone or no longer public (taken by someone else,
  // finished, expired, deleted). That is not a network problem, and retrying cannot fix it.
  if ((isError && isNotFound(error)) || (!isError && !job)) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
        <EmptyState
          title="Oppdraget er ikke tilgjengelig"
          message="Det er fjernet, fullført eller tildelt noen andre."
        />
        <BackLink onPress={() => goBack(router)} />
      </SafeAreaView>
    );
  }

  if (isError || !job) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-page">
        <ErrorState
          title="Kunne ikke laste oppdraget"
          message="Sjekk internettforbindelsen din og prøv igjen."
          actionLabel="Prøv igjen"
          onAction={() => refetch()}
        />
        <BackLink onPress={() => goBack(router)} />
      </SafeAreaView>
    );
  }

  const area = job.location?.city || 'Norge';
  // The maps app opens on the job's pin (on the city when the job has no point).
  const openArea = () => {
    const point = jobPoint(job.location?.coordinates);
    const q = encodeURIComponent(area);
    const at = point ? `${point.latitude},${point.longitude}` : '';
    void Linking.openURL(
      Platform.OS === 'ios'
        ? point
          ? `http://maps.apple.com/?ll=${at}&q=${q}`
          : `http://maps.apple.com/?q=${q}`
        : point
          ? `geo:${at}?q=${at}(${q})`
          : `geo:0,0?q=${q}`
    );
  };
  const photoHeight = Math.round(width * 0.8);
  const priceLabel =
    job.paymentType === 'Timepris'
      ? 'Timepris'
      : job.paymentType === 'Anbud'
        ? 'Anbud · antatt budsjett'
        : 'Fastpris';
  const priceText =
    job.paymentType === 'Timepris' && job.hourlyRate
      ? `${job.hourlyRate.toLocaleString('nb-NO')} kr/t`
      : job.price
        ? `${job.price.toLocaleString('nb-NO')} kr`
        : 'Pris ikke satt';
  const ownerName = poster
    ? poster.companyName ||
      [poster.name, poster.lastName].filter(Boolean).join(' ') ||
      'Oppdragsgiver'
    : '';

  return (
    <SafeAreaView edges={['left', 'right']} className="flex-1 bg-surface">
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 40 }}
        scrollEventThrottle={16}
        onScroll={(e) => {
          const past = e.nativeEvent.contentOffset.y > photoHeight - HEADER_HEIGHT;
          if (past !== pastPhoto) setPastPhoto(past);
        }}
      >
        {/* Photos: swipe edge to edge, the whole photo shown (FINN letterboxes), tap for full screen. */}
        {/* The dark band fills the status bar / notch; the photos start below it, so none is hidden. */}
        <View
          className="bg-[#1C1D1A]"
          style={{ height: photoHeight + insets.top, paddingTop: insets.top }}
        >
          {imageList.length > 0 ? (
            <FlatList
              data={imageList}
              keyExtractor={(uri, index) => `${uri}-${index}`}
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              onMomentumScrollEnd={(e) =>
                setActiveImage(Math.round(e.nativeEvent.contentOffset.x / width))
              }
              renderItem={({ item, index }) => (
                <Pressable
                  onPress={() => setViewerIndex(index)}
                  accessibilityRole="imagebutton"
                  accessibilityLabel={`Bilde ${index + 1} av ${imageList.length}. Vis i full størrelse`}
                  style={{ width, height: photoHeight }}
                >
                  <Image
                    source={{ uri: item }}
                    style={{ width, height: photoHeight }}
                    resizeMode="contain"
                  />
                </Pressable>
              )}
            />
          ) : (
            // No stock photo (it could be taken for the actual job): the category's colour
            // and icon. The title and description follow right below.
            <View style={{ width, height: photoHeight }}>
              <JobTextCover job={job} showText={false} />
            </View>
          )}

          <View pointerEvents="none" className="absolute bottom-3 left-3 flex-row flex-wrap gap-2">
            {job.urgent && (
              <View className="flex-row items-center gap-1 rounded-full bg-brand-deep px-2.5 py-1.5">
                <Zap size={12} color="#FFFFFF" fill="#FFFFFF" />
                <Text className="text-[0.8125rem] font-semibold text-white">Haster</Text>
              </View>
            )}
            {job.promoted && (
              <View className="flex-row items-center gap-1 rounded-full bg-white/95 px-2.5 py-1.5">
                <Zap size={12} color="#2E6641" fill="#2E6641" />
                <Text className="text-[0.8125rem] font-semibold text-[#55584F]">Sponset</Text>
              </View>
            )}
          </View>
          {imageList.length > 1 ? (
            <View
              pointerEvents="none"
              className="absolute bottom-3 right-3 rounded-full bg-black/60 px-2.5 py-1"
            >
              <Text className="text-[0.8125rem] font-semibold text-white">
                {Math.min(activeImage, imageList.length - 1) + 1}/{imageList.length}
              </Text>
            </View>
          ) : null}
        </View>

        {/* FINN: "♡ Legg til favoritt" left, "8 har lagt til som favoritt" right. */}
        <View className="flex-row items-center justify-between px-4 pt-3">
          {!isOwner ? (
            <Pressable
              onPress={() => requireLogin(() => setSaveSheetVisible(true))}
              accessibilityRole="button"
              hitSlop={8}
              className="flex-row items-center gap-1.5 active:opacity-70"
            >
              <Heart
                size={17}
                color={isSaved ? '#B4453A' : TC.brandText}
                fill={isSaved ? '#B4453A' : 'none'}
              />
              <Text className="text-[0.9375rem] font-medium text-brand-text">
                {isSaved ? 'Lagret som favoritt' : 'Legg til favoritt'}
              </Text>
            </Pressable>
          ) : (
            <View />
          )}
          {typeof job.views === 'number' && job.views > 0 ? (
            <Text className="text-[0.8125rem] text-muted">
              {job.views.toLocaleString('nb-NO')} har sett annonsen
            </Text>
          ) : null}
        </View>

        {/* Title */}
        <View className="px-4 pt-4">
          <Text className="text-[1.625rem] font-bold leading-[1.2] tracking-[-0.02em] text-ink">
            {job.title || 'Uten tittel'}
          </Text>
        </View>

        {/* Price (FINN: "Til salgs" + price + "Trygg betaling", the "Fiks ferdig" badge on the right) */}
        <View className="px-4 pt-4">
          <View className="flex-row items-center justify-between">
            <Text className="text-[0.9375rem] text-ink">{priceLabel}</Text>
            <View className="flex-row items-center gap-1 rounded-md bg-tint px-2 py-1">
              <ShieldCheck size={13} color={TC.brandText} />
              <Text className="text-[0.8125rem] font-semibold text-brand-text">SafePay</Text>
            </View>
          </View>
          <Text className="mt-1 text-[2rem] font-bold leading-[1.15] tracking-[-0.03em] text-ink">
            {priceText}
          </Text>
          <Text className="mt-1 text-[0.875rem] text-muted">
            Betales trygt med SafePay · {area}
          </Text>
        </View>

        {/* Main button(s), FINN "Kjøp nå" */}
        <View className="gap-2.5 px-4 pt-5">
          {isOwner ? (
            <>
              <TouchableOpacity
                onPress={() =>
                  isRenovation
                    ? router.push({
                        pathname: '/(app)/renovation-offers',
                        params: { id: id ?? '' },
                      })
                    : router.push({
                        pathname: '/(app)/job-applicants/[serviceId]',
                        params: { serviceId: id ?? '' },
                      })
                }
                className="h-12 items-center justify-center rounded-lg bg-brand"
                activeOpacity={0.9}
              >
                <Text className="text-[1.0625rem] font-semibold text-white">
                  {isRenovation ? 'Se tilbud' : 'Se søkere'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() =>
                  router.push({ pathname: '/(app)/create-job', params: { editId: id ?? '' } })
                }
                className="h-12 items-center justify-center rounded-lg border border-brand-text"
                activeOpacity={0.9}
              >
                <Text className="text-[1.0625rem] font-semibold text-brand-text">
                  Rediger oppdraget
                </Text>
              </TouchableOpacity>
              {/* A job posted without photos: the way to add them (also where the "add
                  photos" reminder lands). Opens the same edit flow, at the photos. */}
              {imageList.length === 0 ? (
                <TouchableOpacity
                  onPress={() =>
                    router.push({
                      pathname: '/(app)/create-job',
                      params: { editId: id ?? '', step: 'photos' },
                    })
                  }
                  className="h-12 flex-row items-center justify-center gap-2 rounded-lg bg-surface-2"
                  activeOpacity={0.9}
                >
                  <ImagePlus size={18} color={TC.brandText} />
                  <Text className="text-[1.0625rem] font-semibold text-brand-text">
                    Legg til bilder
                  </Text>
                </TouchableOpacity>
              ) : null}
            </>
          ) : (
            <TouchableOpacity
              onPress={handlePrimaryAction}
              disabled={primaryDisabled}
              accessibilityState={{ disabled: primaryDisabled }}
              className={`h-12 items-center justify-center rounded-lg ${primaryDisabled ? 'bg-surface-2' : 'bg-brand'}`}
              activeOpacity={0.9}
            >
              <Text
                className={`text-[1.0625rem] font-semibold ${primaryDisabled ? 'text-muted' : 'text-white'}`}
              >
                {primaryCtaLabel}
              </Text>
            </TouchableOpacity>
          )}
          {/* A renovation project with an accepted offer: its contract, for both parties. */}
          {job?.renovation?.acceptedRequestId && (isOwner || myRequestStatuses.has('accepted')) ? (
            <TouchableOpacity
              onPress={() =>
                router.push({ pathname: '/(app)/renovation-contract', params: { id: id ?? '' } })
              }
              className="h-12 items-center justify-center rounded-lg border border-brand-text"
              activeOpacity={0.9}
            >
              <Text className="text-[1.0625rem] font-semibold text-brand-text">Se avtalen</Text>
            </TouchableOpacity>
          ) : null}
          {justApplied ? (
            <View
              testID="apply-success"
              accessibilityLiveRegion="polite"
              className="flex-row items-start gap-2 rounded-xl bg-tint px-4 py-3"
            >
              <BadgeCheck size={18} color={TC.brandText} style={{ marginTop: 1 }} />
              <Text className="flex-1 text-[0.875rem] leading-5 text-ink">
                Forespørselen er sendt. Oppdragsgiveren får beskjed, og dere kan skrive sammen i
                Meldinger.
              </Text>
            </View>
          ) : null}
          {/* Only where the user can still apply: on their own job or a closed one it says nothing. */}
          {usage && !isOwner && !blockReason ? (
            <Text
              testID="contact-usage-summary"
              className="rounded-xl bg-surface-2 px-4 py-3 text-[0.875rem] text-muted"
            >
              Kontakter denne perioden: {usage.used} brukt av {usage.limit} · {usage.remaining}{' '}
              igjen
            </Text>
          ) : null}
        </View>

        {/* Safe-payment box (FINN: "Trygg handel med Fiks ferdig") */}
        <View className="px-4 pt-5">
          <View className="flex-row gap-3 rounded-xl border border-line p-4">
            <ShieldCheck size={22} color={TC.brandText} />
            <View className="flex-1">
              <Text className="text-[1.0625rem] font-semibold text-ink">
                Trygg handel med SafePay
              </Text>
              <Text className="mt-1 text-[0.875rem] leading-5 text-ink-2">
                Pengene holdes trygt hos Jobblo til du har godkjent jobben. Starter ikke utføreren
                innen fristen, får du alt tilbake – og blir dere uenige, hjelper Jobblo dere.
              </Text>
            </View>
          </View>
        </View>

        {/* FINN: "Hvis du lurer på noe om varen, så send en melding til selger" */}
        {!isOwner ? (
          <View className="flex-row items-start gap-2 px-4 pt-4">
            <MessageCircle size={16} color={tc('#63665F', 'muted')} style={{ marginTop: 2 }} />
            <Text className="flex-1 text-[0.875rem] leading-5 text-muted">
              Lurer du på noe om oppdraget? Søk på oppdraget, så kan du og oppdragsgiveren sende
              meldinger til hverandre.
            </Text>
          </View>
        ) : null}

        {/* Key facts (FINN: Tilstand · Merke · Modell) */}
        <Section>
          <Fact
            label="Type"
            value={
              job.customerType === 'business'
                ? 'Bedriftsoppdrag'
                : job.customerType === 'private'
                  ? 'Privat oppdrag'
                  : null
            }
          />
          <Fact
            label="Kategori"
            value={job.categories?.length ? job.categories.join(', ') : null}
          />
          <Fact label="Varighet" value={formatDuration(job.duration)} />
          <Fact
            label="Utstyr"
            value={job.equipment ? (EQUIPMENT_LABELS[job.equipment] ?? null) : null}
          />
          <Fact label="Når" value={formatWhen(job.fromDate, job.toDate)} />
          <Fact label="Status" value={job.status ? serviceStatusLabel(job.status) : null} />
        </Section>

        {/* Description (FINN: "Beskrivelse av varen") */}
        <Section title="Beskrivelse av oppdraget">
          <Text className="text-[1.0625rem] leading-[1.55] text-ink">
            {job.description || 'Ingen beskrivelse tilgjengelig.'}
          </Text>
          {job.tags?.length > 0 ? (
            <View className="mt-4 flex-row flex-wrap gap-2">
              {job.tags.map((tag) => (
                <View key={tag} className="rounded-full bg-surface-2 px-3 py-1.5">
                  <Text className="text-[0.8125rem] font-medium text-ink-2">{tag}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </Section>

        {/* Job owner card (FINN seller card: name, BankID, member since, reviews) */}
        {poster ? (
          <Section>
            <Pressable
              onPress={() =>
                router.push({
                  pathname: '/(app)/users/[userId]',
                  params: { userId: String(poster._id) },
                })
              }
              accessibilityRole="button"
              accessibilityLabel={`Se profilen til ${ownerName}`}
              className="flex-row items-center gap-3.5 rounded-xl border border-line p-4 active:bg-surface-2"
            >
              <View className="h-14 w-14 items-center justify-center overflow-hidden rounded-full bg-tint">
                {poster.avatarUrl ? (
                  <Image
                    source={{ uri: poster.avatarUrl }}
                    className="h-full w-full"
                    resizeMode="cover"
                  />
                ) : (
                  <Text className="text-[1.0625rem] font-semibold text-brand-text">
                    {ownerName.charAt(0).toUpperCase()}
                  </Text>
                )}
              </View>
              <View className="min-w-0 flex-1">
                <Text className="text-[1.0625rem] font-semibold text-ink" numberOfLines={1}>
                  {ownerName}
                </Text>
                {poster.verified ? (
                  <View className="mt-1 flex-row items-center gap-1">
                    <BadgeCheck size={14} color={TC.brandText} />
                    <Text className="text-[0.8125rem] font-medium text-brand-text">
                      Verifisert med BankID
                    </Text>
                  </View>
                ) : null}
                {/* As on the website: "Bedrift" for companies, no badge for private people. */}
                {poster.role === 'company' || poster.createdAt ? (
                  <Text className="mt-1 text-[0.8125rem] text-muted">
                    {[
                      poster.role === 'company' ? 'Bedrift' : '',
                      poster.createdAt
                        ? `Har vært på Jobblo siden ${new Date(poster.createdAt).getFullYear()}`
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                ) : null}
                <View className="mt-1.5 flex-row items-center gap-1">
                  <Star
                    size={13}
                    color={TC.brandText}
                    fill={poster.averageRating ? TC.brandText : 'none'}
                  />
                  <Text className="text-[0.8125rem] text-ink-2">
                    {poster.averageRating
                      ? `${poster.averageRating.toFixed(1)} · ${poster.reviewCount ?? 0} ${poster.reviewCount === 1 ? 'vurdering' : 'vurderinger'}`
                      : 'Ingen vurderinger ennå'}
                    {poster.completedJobs ? ` · ${poster.completedJobs} fullførte med SafePay` : ''}
                  </Text>
                </View>
              </View>
              <ChevronRight size={18} color={tc('#9B9E96', 'subtle')} />
            </Pressable>
          </Section>
        ) : null}

        {/* Where (FINN: "📍 2818 Gjøvik" + map): the area only, never the street address. */}
        <Section title="Hvor er jobben?">
          <JobAreaMap coordinates={job.location?.coordinates} area={area} onPress={openArea} />
          <Pressable
            onPress={openArea}
            accessibilityRole="link"
            accessibilityLabel={`Vis ${area} i kart`}
            className="mt-3 flex-row items-center gap-1.5 self-start active:opacity-70"
          >
            <MapPin size={16} color={TC.brandText} />
            <Text className="text-[0.9375rem] font-medium text-brand-text">{area}</Text>
          </Pressable>
        </Section>

        {/* About the listing (FINN: "Om annonsen" · FINN-kode · Sist endret) */}
        <Section title="Om annonsen">
          <Fact label="Oppdrags-ID" value={id ? id.slice(-8).toUpperCase() : null} />
          <Fact label="Lagt ut" value={formatDate(job.createdAt, true)} />
          <Fact
            label="Sist endret"
            value={job.updatedAt ? formatDate(job.updatedAt, true) : null}
          />
          {!isOwner ? (
            <Pressable
              onPress={() => requireLogin(() => setReportVisible(true))}
              accessibilityRole="button"
              className="mt-3 flex-row items-center gap-1.5 self-start active:opacity-70"
            >
              <Flag size={14} color={TC.brandText} />
              <Text className="text-[0.875rem] font-medium text-brand-text">
                Rapporter svindel eller regelbrudd
              </Text>
            </Pressable>
          ) : null}

          {/* Breadcrumb (FINN: "FINN / Elektronikk og hvitevarer / Telefoner") */}
          <Text className="mt-5 text-[0.8125rem] text-muted">
            Jobblo{job.categories?.[0] ? ` / ${job.categories[0]}` : ''} / {area}
          </Text>
        </Section>

        {id ? (
          <SimilarJobs
            jobId={id}
            viewerId={currentUserId || null}
            appliedJobIds={appliedJobIdsOf(requestsQuery.data, currentUserId || null)}
          />
        ) : null}
      </ScrollView>

      {/* Like Hjem: once the photo has scrolled away, the page colour sits behind the status bar so
          nothing runs under the clock. */}
      <Animated.View
        pointerEvents="none"
        className="absolute left-0 right-0 top-0 bg-page"
        style={{
          height: insets.top,
          opacity: barFade,
          zIndex: 30,
          elevation: 30,
          shadowColor: 'transparent',
        }}
      />

      {/* Fixed over the scroll view (FINN): the glass buttons stay at the top while the page scrolls. */}
      <View
        pointerEvents="box-none"
        className="absolute left-0 right-0 top-0 flex-row items-center justify-between px-4"
        style={{
          marginTop: insets.top + HEADER_TOP,
          height: HEADER_ROW,
          zIndex: 40,
          elevation: 40,
          shadowColor: 'transparent',
        }}
      >
        <GlassButton label="Tilbake" onPress={() => goBack(router)}>
          <ArrowLeft size={19} color={TC.ink} />
        </GlassButton>
        <View className="flex-row gap-2.5">
          <GlassButton label="Del oppdrag" onPress={() => void handleShare()}>
            <Share2 size={18} color={TC.ink} />
          </GlassButton>
          {/* Lagre i liste: on every job, your own too (it was hidden there). */}
          <GlassButton
            label={isSaved ? 'Fjern fra lagrede lister' : 'Lagre i liste'}
            onPress={() => requireLogin(() => setSaveSheetVisible(true))}
          >
            {savedLoading ? (
              <View className="h-4 w-4" />
            ) : (
              <Heart
                size={18}
                color={isSaved ? '#B4453A' : TC.ink}
                fill={isSaved ? '#B4453A' : 'none'}
              />
            )}
          </GlassButton>
        </View>
      </View>

      <ImageViewer images={imageList} index={viewerIndex} onClose={() => setViewerIndex(null)} />

      {isApplyModalOpen ? (
        <ApplyModal
          visible
          onClose={() => setIsApplyModalOpen(false)}
          onSubmit={handleApplySubmit}
          offerMode={isRenovation}
          jobTitle={job?.title}
          isLoading={isApplyLoading}
          error={applyError}
          offerSafePayChoice={!jobUsesSafePay}
          connectStatus={
            connectStatusQuery.isLoading
              ? 'loading'
              : connectStatusQuery.isError
                ? 'unavailable'
                : connectStatusQuery.data?.payoutReady === true
                  ? 'ready'
                  : 'required'
          }
          onGoToPayout={() => {
            // The dialog is a native Modal above every screen: close it, or it stays over Utbetalinger.
            setIsApplyModalOpen(false);
            // withAnchor: Min Jobblo stays under Utbetalinger in the profile stack.
            router.push(
              { pathname: '/profile/settings/payout', params: { from: 'job' } },
              { withAnchor: true }
            );
          }}
        />
      ) : null}

      <ContactLimitSheet
        limit={contactLimit}
        serviceId={id ?? ''}
        onClose={() => setContactLimit(null)}
        onPaid={() => {
          // The extra contact is for this job: send the same application again.
          setContactLimit(null);
          setApplyError(null);
          setIsApplyModalOpen(true);
          applyToJob({
            serviceId: id ?? '',
            message: lastApplyMessage.current,
            providerWantsSafePay: lastWantsSafePay.current,
          });
        }}
        onUpgrade={() => {
          setContactLimit(null);
          router.push('/profile/membership');
        }}
      />

      <SaveToListSheet
        visible={saveSheetVisible}
        onClose={() => setSaveSheetVisible(false)}
        serviceId={id ?? ''}
        serviceTitle={job?.title}
      />
      <ReportJobSheet
        visible={reportVisible}
        serviceId={id ?? ''}
        onClose={() => setReportVisible(false)}
      />
    </SafeAreaView>
  );
}
