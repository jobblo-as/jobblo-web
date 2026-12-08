import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { isAxiosError, type AxiosError } from 'axios';
import { toast } from 'react-hot-toast';
import { useUserStore } from '../../stores/userStore';
import {
  useJobDetailQuery,
  useCreateJobRequestMutation,
  useMyJobRequestsQuery,
} from '../../features/jobDetail/hook.ts';

import JobButton from '../../components/job/JobButton.tsx';
import RelatedJobs from '../../components/job/RelatedJobs.tsx';
import { JobDetailSkeleton } from '../../components/Loading/JobDetailSkeleton.tsx';
import { useFavoriteToggle } from '../../features/favorites/hook/useFavoriteToggle.ts';
import { lazy, Suspense, useState, useEffect } from 'react';
const MapComponent = lazy(() =>
  import('../../components/component/map/MapComponent').then((module) => ({
    default: module.MapComponent,
  }))
);
import {
  Share2,
  MapPin,
  Star,
  Bookmark,
  Zap,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  ShieldCheck,
  ImagePlus,
  X,
} from 'lucide-react';
import { BackLink } from '../../components/Ui/BackLink';
import { dateFormatter } from '../../utils/dateFormatter';
import { isClosedService, statusLabel } from '../../constants/statuses';
import { listingUrl } from '../../utils/shareListing';

const SITE_URL =
  (import.meta.env.VITE_PUBLIC_SITE_URL as string | undefined)?.replace(/\/$/, '') ||
  'https://jobblo.no';
import { ShareModal } from '../../components/shared/ShareModal/ShareModal';
import { UpgradeModal, type ExtraContactOffer } from '../../components/shared/UpgradeModal';
import OrderRequestModal from '../../components/job/OrderRequestModal';
import RenovationOfferModal from '../../components/job/RenovationOfferModal';
import PromoteJobCard from '../../components/job/PromoteJobCard';
import type { OfferInput } from '../../api/orderAPI';
import ReportJobModal from '../../components/job/ReportJobModal';
import { submitUserJobReport } from '../../api/admin/jobReports';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getConnectStatus,
  getContactEntitlements,
  getExtraContactStatus,
  getUrgentStatus,
} from '../../api/stripeAPI';

import { useConfigByKey, usePlans, usePublicSettings } from '../../features/plans/hooks';
import { estimatedJobTotal } from '../../utils/jobTotal';
import { errorBody } from '../../utils/getErrorMessage';
import { equipmentLabel, formatDuration } from '../../types/Jobs';
import { JobTextCover } from '../../components/component/jobCard/JobTextCover';

const DEFAULT_SHARE_IMAGE = `${SITE_URL}/assets/share-image.png`;

function truncateText(value: string | undefined | null, limit: number): string {
  const text = String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd() + '…';
}

function absoluteImageUrl(image: unknown): string | null {
  if (!image || typeof image !== 'string') return null;
  const trimmed = image.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'https://');
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  return `${SITE_URL}/${trimmed.replace(/^\/+/, '')}`;
}

function upsertMeta(attr: 'name' | 'property', key: string, value: string | null) {
  if (typeof document === 'undefined') return;
  const selector = `meta[${attr}="${key}"]`;
  let el = document.head.querySelector<HTMLMetaElement>(selector);
  if (!el && value) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  if (el) {
    if (value) el.setAttribute('content', value);
    else el.remove();
  }
}

function useListingSeo(
  job: { title?: string; description?: string; images?: unknown[] } | undefined,
  serviceId: string | undefined
) {
  useEffect(() => {
    if (typeof document === 'undefined') return;

    const title = job?.title?.trim() || 'Oppdrag på Jobblo';
    const displayTitle = `${title} – Jobblo`;
    const baseDescription =
      job?.description ||
      'Finn eller legg ut oppdrag i Norge. Trygg betaling med SafePay på Jobblo.';
    const description = truncateText(baseDescription, 200);
    const firstImage =
      absoluteImageUrl(
        Array.isArray(job?.images)
          ? job.images.find((i: unknown) => typeof i === 'string' && i.trim())
          : null
      ) || DEFAULT_SHARE_IMAGE;
    const url = serviceId ? listingUrl(serviceId) : SITE_URL;

    document.title = displayTitle;
    upsertMeta('name', 'description', description);
    upsertMeta('property', 'og:title', title);
    upsertMeta('property', 'og:description', description);
    upsertMeta('property', 'og:url', url);
    upsertMeta('property', 'og:image', firstImage);
    upsertMeta('property', 'og:image:secure_url', firstImage);
    upsertMeta('property', 'og:type', 'article');
    upsertMeta('property', 'og:site_name', 'Jobblo');
    upsertMeta('property', 'og:locale', 'nb_NO');
    upsertMeta('name', 'twitter:card', 'summary_large_image');
    upsertMeta('name', 'twitter:title', title);
    upsertMeta('name', 'twitter:description', description);
    upsertMeta('name', 'twitter:image', firstImage);

    let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'canonical';
      document.head.appendChild(link);
    }
    link.href = url;
  }, [job, serviceId]);
}

const JobListingDetailPage = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [touchStart, setTouchStart] = useState<number | null>(null);
  const [touchEnd, setTouchEnd] = useState<number | null>(null);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isUpgradeModalOpen, setIsUpgradeModalOpen] = useState(false);
  const [isOrderModalOpen, setIsOrderModalOpen] = useState(false);
  const [isConnectRequiredModalOpen, setIsConnectRequiredModalOpen] = useState(false);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [isTimerActive, setIsTimerActive] = useState(false);
  const [unlockTime, setUnlockTime] = useState<string | null>(null);
  const [timeLeft, setTimeLeft] = useState<string>('');
  const [upgradeInfo, setUpgradeInfo] = useState<{
    message?: string;
    limit?: number;
    usage?: number;
    serviceId?: string;
    extraContact?: ExtraContactOffer;
  }>({});
  const [searchParams, setSearchParams] = useSearchParams();

  const createJobRequestMutation = useCreateJobRequestMutation();

  const submitReportMutation = useMutation({
    mutationFn: (payload: { reportType: string; description: string }) =>
      submitUserJobReport(id!, payload),
    onSuccess: () => {
      toast.success('Takk! Rapporten din er sendt til oss. Vi ser på saken.');
      setIsReportModalOpen(false);
    },
    onError: (err) => {
      toast.error(
        errorBody(err)?.error ||
          errorBody(err)?.message ||
          'Kunne ikke sende rapporten. Prøv igjen.'
      );
    },
  });

  const isAuth = useUserStore((state) => state.isAuthenticated);
  const currentUser = useUserStore((state) => state.user);
  const entitlementsQuery = useQuery<
    {
      includedContacts: number;
      consumedIncludedContacts: number;
      remainingIncludedContacts: number;
    },
    AxiosError<{ code?: string }>
  >({
    queryKey: ['v2-contact-entitlements', currentUser?._id],
    queryFn: getContactEntitlements,
    enabled: isAuth,
    retry: false,
  });
  const connectStatusQuery = useQuery({
    queryKey: ['connect-readiness', currentUser?._id],
    queryFn: () => getConnectStatus(),
    enabled: isAuth,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  const { data: plans } = usePlans();
  const { data: jobRequests } = useMyJobRequestsQuery(isAuth);
  const accountPlanType = currentUser?.role === 'company' ? 'business' : 'private';
  const currentPlan = plans?.find(
    (plan) =>
      plan.name === (currentUser?.subscription || 'Standard') && plan.type === accountPlanType
  );
  const entitlementErrorCode = entitlementsQuery.error?.response?.data?.code;
  const useLegacyContactUsage =
    entitlementsQuery.isError && entitlementErrorCode === 'SUBSCRIPTION_V2_ENTITLEMENTS_DISABLED';
  const includedContactLimit =
    entitlementsQuery.data?.includedContacts ??
    (useLegacyContactUsage ? currentPlan?.entitlements?.freeContact : undefined);
  const includedContactsUsed =
    entitlementsQuery.data?.consumedIncludedContacts ??
    (useLegacyContactUsage ? currentUser?.monthlyContactUsage || 0 : undefined);
  const includedContactsRemaining =
    entitlementsQuery.data?.remainingIncludedContacts ??
    (includedContactLimit !== undefined && includedContactsUsed !== undefined
      ? Math.max(0, includedContactLimit - includedContactsUsed)
      : undefined);
  const freeJobsToggle = useConfigByKey('FREE_PRIVATE_JOBS_UNDER_10000').data?.value === true;
  const freeJobLimit = usePublicSettings().FREE_PRIVATE_JOB_PRICE_LIMIT;

  const {
    isFavorited,
    handleFavoriteClick,
    isLoading: favLoading,
  } = useFavoriteToggle(id!, isAuth);
  const {
    data: job,
    isLoading: isJobLoading,
    error: jobError,
    refetch: refetchJob,
  } = useJobDetailQuery(id!);
  const isOwnJob = job?.userId?._id === currentUser?._id;
  // The owner's "Betal trygt med SafePay" choice (on unless they chose direct payment).
  const jobUsesSafePay =
    (job as { safePayPreferred?: boolean } | undefined)?.safePayPreferred !== false;

  useListingSeo(job, id);

  // Back from Stripe after buying an extra contact for this job: confirm it with the
  // server (never trust the redirect alone), then open the application form.
  useEffect(() => {
    const outcome = searchParams.get('extra_contact');
    if (!outcome || !isAuth) return;
    const sessionId = searchParams.get('session_id');
    setSearchParams({}, { replace: true });
    if (outcome !== 'success' || !sessionId) {
      toast('Betalingen for ekstra kontakt ble avbrutt.', { id: 'extra-contact-return' });
      return;
    }
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 10 && !cancelled; attempt += 1) {
        try {
          const data = await getExtraContactStatus(sessionId);
          if (cancelled) return; // unmounted (or StrictMode's second run took over)
          if (data.status === 'paid') {
            void entitlementsQuery.refetch();
            toast.success('Ekstra kontakt er betalt. Send forespørselen nå.');
            setIsOrderModalOpen(true);
            return;
          }
          if (data.status === 'consumed') return;
          if (data.status === 'expired') {
            toast.error('Betalingen ble ikke fullført.');
            return;
          }
        } catch {
          // Retry below; the webhook may still be on its way.
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      if (!cancelled) toast('Betalingen bekreftes fortsatt. Prøv å sende forespørselen om litt.');
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuth]);

  // Hast (39 kr) bought for a published job (the app's flow): back from Stripe, confirm with
  // the server, never the redirect alone. The web pays on "Nesten ferdig" before publishing.
  const queryClient = useQueryClient();
  useEffect(() => {
    const outcome = searchParams.get('urgent');
    if (!outcome || !isAuth) return;
    const sessionId = searchParams.get('session_id');
    setSearchParams({}, { replace: true });
    if (outcome !== 'success' || !sessionId) {
      toast('Betalingen for Hast ble avbrutt. Oppdraget er publisert uten «Haster».', {
        id: 'urgent-return',
      });
      return;
    }
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 10 && !cancelled; attempt += 1) {
        try {
          const data = await getUrgentStatus(sessionId);
          if (cancelled) return; // the page was left while this answered
          // consumed: the mark was used already, still a paid Haster purchase.
          if (data.status === 'paid' || data.status === 'consumed') {
            toast.success('Betalt. Oppdraget er merket «Haster».');
            queryClient.invalidateQueries({ queryKey: ['jobDetail', id] });
            return;
          }
          if (data.status === 'expired') {
            toast.error('Betalingen ble ikke fullført.');
            return;
          }
          if (data.status === 'refunding' || data.status === 'refunded') {
            toast('Betalingen for «Haster» er refundert.');
            return;
          }
        } catch {
          // Retry below; the webhook may still be on its way.
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      if (!cancelled) toast('Betalingen bekreftes fortsatt. «Haster» vises når den er klar.');
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuth]);

  useEffect(() => {
    if (isAuth && currentUser && plans && jobRequests && job) {
      if (entitlementsQuery.isLoading || entitlementsQuery.isSuccess) {
        setIsTimerActive(false);
        setUnlockTime(null);
        return;
      }
      if (!useLegacyContactUsage) {
        setIsTimerActive(false);
        setUnlockTime(null);
        return;
      }

      // Bypass cooldown if the job is under the admin's free limit and the toggle is ON
      // (private users only). The backend applies the same setting (v2Entitlements).
      // The estimated total (Timepris: rate × hours); an unknown total is never a small job.
      const jobTotal = estimatedJobTotal(job);
      const isFreeSmallJob =
        accountPlanType === 'private' &&
        freeJobsToggle &&
        jobTotal !== null &&
        jobTotal < freeJobLimit;

      if (isFreeSmallJob) {
        setIsTimerActive(false);
        setUnlockTime(null);
        return;
      }

      const usage = currentUser.monthlyContactUsage || 0;
      const freeLimit = currentPlan?.entitlements?.freeContact || 0;

      if (currentPlan && usage >= freeLimit) {
        const cooldownMinutes = currentPlan.entitlements.ContactUnlock || 0;
        if (cooldownMinutes > 0) {
          // Only requests this user *sent*. /orders/requests/my returns received
          // ones too, so a job poster whose listing had just been applied to was
          // shown a bogus "Åpner for deg om 4:32" on completely unrelated jobs.
          const sentRequests = jobRequests.filter((req) => req.customerId?._id === currentUser._id);
          const lastRequest = [...sentRequests].sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          )[0];

          if (lastRequest) {
            const unlockAt = new Date(
              new Date(lastRequest.createdAt).getTime() + cooldownMinutes * 60 * 1000
            );

            if (new Date() < unlockAt) {
              setUnlockTime(unlockAt.toISOString());
              setIsTimerActive(true);
              return;
            }
          }
        }
      }

      // Nothing above applied — clear any cooldown left over from a previous
      // render, otherwise the button stays disabled after the wait has expired.
      setIsTimerActive(false);
      setUnlockTime(null);
    }
  }, [
    isAuth,
    currentUser,
    plans,
    jobRequests,
    job,
    freeJobsToggle,
    freeJobLimit,
    accountPlanType,
    currentPlan,
    entitlementsQuery.isLoading,
    entitlementsQuery.isSuccess,
    useLegacyContactUsage,
  ]);

  // Only a *pending* request blocks re-applying — that is exactly what the
  // backend enforces (orderController: findOne({..., status: 'pending'})).
  // Without the status filter, applicants who were mass-declined when someone
  // else won the contract stayed stuck on a disabled "Forespørsel sendt"
  // forever, with no notification and no way to apply again.
  // An accepted request blocks too: accepting leaves the job open until payment, and the
  // backend now refuses a second request from an accepted applicant (it used to take it).
  const wasAccepted = jobRequests?.some(
    (req) =>
      req.serviceId?._id === id &&
      req.customerId?._id === currentUser?._id &&
      req.status === 'accepted'
  );
  const hasRequested =
    wasAccepted ||
    jobRequests?.some(
      (req) =>
        req.serviceId?._id === id &&
        req.customerId?._id === currentUser?._id &&
        req.status === 'pending'
    );

  const wasDeclined = jobRequests?.some(
    (req) =>
      req.serviceId?._id === id &&
      req.customerId?._id === currentUser?._id &&
      req.status === 'declined' &&
      // The applicant's own withdrawal is not "ikke valgt denne gangen".
      !req.withdrawnAt
  );

  // ── Service status guard ───────────────────────────────────────────────────
  // The list lives in constants/statuses.ts. The local copy was missing
  // awaiting_payment, paid and waiting_for_approval — all three are written by
  // the backend — so a job in any of them kept an enabled "Send forespørsel"
  // and printed its raw status string as the chip.
  // A renovation project takes offers; once the customer accepted one it is taken.
  const isRenovation = Boolean(job?.renovation?.plan);
  const projectTaken = Boolean(job?.renovation?.acceptedRequestId);
  const isServiceClosed =
    !!job &&
    (isClosedService(job.status) ||
      // An order holds the job although the listing still reads open (the server refuses).
      (job.hasActiveOrder === true && !isOwnJob && !hasRequested) ||
      (projectTaken && !isOwnJob && !hasRequested));
  // Closed to applicants only: the owner still reaches «Se søkere» on a paid, ongoing or
  // finished job (scan3 W-4), and is not told it cannot apply to it.
  const applyClosed = isServiceClosed && !isOwnJob;
  // Blue for four different states, plus grey, red and amber — seven colours saying one
  // thing: you cannot apply. The emoji that led each of them (✅ 🔨 ❌ ⏰ 🔒 ⏸️) went with
  // them. Two tones now: quiet for "finished", dark for "someone else has it".
  const SERVICE_STATUS_LABELS: Record<string, { label: string; cls: string }> = {
    completed: { label: 'Oppdraget er fullført', cls: 'bg-[#F4F6F0] text-[#63665F]' },
    in_progress: { label: 'Utfører er valgt — arbeidet pågår', cls: 'bg-[#122A1C] text-white' },
    closed: { label: 'Oppdraget er lukket', cls: 'bg-[#F4F6F0] text-[#63665F]' },
    cancelled: { label: 'Oppdraget er kansellert', cls: 'bg-[#F4F6F0] text-[#63665F]' },
    expired: { label: 'Oppdraget har utløpt', cls: 'bg-[#F4F6F0] text-[#63665F]' },
    awaiting_payment: {
      label: 'Utfører er valgt — venter på betaling',
      cls: 'bg-[#122A1C] text-white',
    },
    paid: { label: 'Betalt — arbeidet starter snart', cls: 'bg-[#122A1C] text-white' },
    waiting_for_approval: { label: 'Venter på godkjenning', cls: 'bg-[#122A1C] text-white' },
  };

  const [lng, lat] = job?.location?.coordinates || [0, 0];
  const hasCoordinates = job?.location?.coordinates && (lng !== 0 || lat !== 0);

  const handleCreateOrder = async () => {
    if (!isAuth) {
      toast.error('Vennligst logg inn for å sende forespørsel');
      navigate('/login');
      return;
    }
    if (!job?._id) return;

    if (isOwnJob) {
      navigate(isRenovation ? `/oppussing/${job._id}/tilbud` : `/job-applicants/${job._id}`);
      return;
    }

    // Prevent ordering own job even if button is clicked somehow
    if (job.userId?._id === currentUser?._id) {
      toast.error('Du kan ikke bestille ditt eget oppdrag.');
      return;
    }

    // Payout set-up is needed only when SafePay may be used: the owner prefers it (default).
    // On a job the owner pays directly, the applicant can still ask for SafePay in the dialog.
    if (jobUsesSafePay && connectStatusQuery.data?.payoutReady !== true) {
      setIsConnectRequiredModalOpen(true);
      if (connectStatusQuery.isError) void connectStatusQuery.refetch();
      return;
    }

    setIsOrderModalOpen(true);
  };

  const handleOrderSubmit = (
    message: string | undefined,
    wantsSafePay = false,
    offer?: OfferInput
  ) => {
    if (!job?._id) return;
    if ((jobUsesSafePay || wantsSafePay) && connectStatusQuery.data?.payoutReady !== true) {
      setIsOrderModalOpen(false);
      setIsConnectRequiredModalOpen(true);
      return;
    }

    createJobRequestMutation.mutate(
      { serviceId: job._id, message, providerWantsSafePay: wantsSafePay, offer },
      {
        onSuccess: () => {
          setIsOrderModalOpen(false);
          toast.success(
            offer
              ? 'Tilbudet er sendt. Kunden kan svare deg i chatten.'
              : 'Forespørsel sendt! Venter på godkjenning.'
          );
        },
        onError: (err) => {
          const response = isAxiosError<{
            code?: string;
            error?: string;
            message?: string;
            isDelayed?: boolean;
            unlockAt?: string;
            upgradeRequired?: boolean;
            limit?: number;
            usage?: number;
            extraContact?: ExtraContactOffer;
          }>(err)
            ? err.response
            : undefined;
          if (response?.data?.code === 'STRIPE_CONNECT_REQUIRED') {
            setIsOrderModalOpen(false);
            setIsConnectRequiredModalOpen(true);
            void connectStatusQuery.refetch();
            return;
          }
          if (response?.status === 403 && response.data?.isDelayed) {
            setUnlockTime(response.data.unlockAt ?? null);
            setIsTimerActive(true);
            setIsOrderModalOpen(false);
            toast.error(response.data.message ?? '');
            return;
          }
          const errorCode = response?.data?.code;
          if (
            errorCode === 'CONTACT_LIMIT_REACHED' ||
            errorCode === 'PAID_SUBSCRIPTION_REQUIRED' ||
            response?.status === 402 ||
            response?.data?.upgradeRequired
          ) {
            setUpgradeInfo({
              message:
                errorCode === 'CONTACT_LIMIT_REACHED'
                  ? 'Du har brukt alle inkluderte kontakter denne perioden.'
                  : response?.data?.message,
              limit: includedContactLimit ?? response?.data?.limit,
              usage: includedContactsUsed ?? response?.data?.usage,
              serviceId: job._id,
              extraContact: response?.data?.extraContact,
            });
            setIsOrderModalOpen(false);
            setIsUpgradeModalOpen(true);
            return;
          }
          toast.error(
            response?.data?.error || response?.data?.message || 'Kunne ikke sende forespørsel'
          );
        },
      }
    );
  };

  const isMessageLoading = createJobRequestMutation.isPending;

  const handleShare = () => {
    setIsShareModalOpen(true);
  };

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (isTimerActive && unlockTime) {
      const calculateTimeLeft = () => {
        const difference = new Date(unlockTime).getTime() - new Date().getTime();
        if (difference <= 0) {
          setIsTimerActive(false);
          setUnlockTime(null);
          setTimeLeft('');
          return;
        }

        const minutes = Math.floor(difference / 1000 / 60);
        const seconds = Math.floor((difference / 1000) % 60);
        setTimeLeft(`${minutes}:${seconds < 10 ? `0${seconds}` : seconds}`);
      };

      calculateTimeLeft();
      interval = setInterval(calculateTimeLeft, 1000);
    }
    return () => clearInterval(interval);
  }, [isTimerActive, unlockTime]);

  const handleNextImage = () => {
    if (!job?.images) return;
    setSelectedImageIndex((prev) => (prev + 1) % job.images.length);
  };

  const handlePrevImage = () => {
    if (!job?.images) return;
    setSelectedImageIndex((prev) => (prev - 1 + job.images.length) % job.images.length);
  };

  // Touch handlers for mobile swipe
  const minSwipeDistance = 50;
  const onTouchStart = (e: React.TouchEvent) => {
    setTouchEnd(null);
    setTouchStart(e.targetTouches[0].clientX);
  };

  const onTouchMove = (e: React.TouchEvent) => {
    setTouchEnd(e.targetTouches[0].clientX);
  };

  const onTouchEnd = () => {
    if (!touchStart || !touchEnd || !job?.images) return;
    const distance = touchStart - touchEnd;
    const isLeftSwipe = distance > minSwipeDistance;
    const isRightSwipe = distance < -minSwipeDistance;

    if (isLeftSwipe) {
      handleNextImage();
    } else if (isRightSwipe) {
      handlePrevImage();
    }
  };

  const formatDate = (dateString: string) => {
    if (!dateString) return '-';
    return dateFormatter.toShortDate(dateString);
  };

  // Loading State
  if (isJobLoading) {
    return (
      <div className="min-h-screen bg-[#EFF0EA]">
        <div className="mx-auto max-w-300 px-4 py-8 sm:px-6">
          <JobDetailSkeleton />
        </div>
      </div>
    );
  }

  // Not available. The API answers 404 for a job that is completed, closed or removed when the
  // viewer is not a party to it (it does not confirm which), so the text must not blame the
  // link: "finnes ikke … lenken er feil" was wrong for every finished job. Any other failure is
  // a loading problem and gets a retry instead.
  if (!job) {
    const unavailable = !jobError || (isAxiosError(jobError) && jobError.response?.status === 404);
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#EFF0EA] p-4">
        <div className="w-full max-w-md rounded-3xl border border-[#E6E7E1] bg-white p-10 text-center">
          <span className="mx-auto mb-4 flex size-11 items-center justify-center rounded-full bg-[#EAF1E9] text-[#2E6641]">
            <MapPin size={20} strokeWidth={2} />
          </span>
          <p className="text-[1.0625rem] font-semibold text-[#0B0B0B]">
            {unavailable ? 'Oppdraget er ikke lenger tilgjengelig' : 'Kunne ikke laste oppdraget'}
          </p>
          <p className="mx-auto mt-2 max-w-sm text-[0.875rem] leading-relaxed text-[#63665F]">
            {unavailable
              ? 'Det kan være fullført, lukket eller fjernet av den som la det ut.'
              : 'Sjekk internettforbindelsen din og prøv igjen.'}
          </p>
          <button
            onClick={() => (unavailable ? navigate('/home') : void refetchJob())}
            className="mt-6 inline-flex h-11 items-center justify-center rounded-full bg-[#2E6641] px-6 text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#255335]"
          >
            {unavailable ? 'Se andre oppdrag' : 'Prøv igjen'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#EFF0EA] pb-16">
      <div className="mx-auto max-w-300 px-4 pt-6 sm:px-6">
        <BackLink fallback="/home" />

        {/* The gallery and the decision panel sit side by side; everything else runs
            under the gallery. The old layout stacked six identical white boxes down the
            right column, so the price, the apply button and the map all carried the same
            weight and the one action on the page had to be hunted for. */}
        <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:gap-10">
          {/* ── Left: gallery + content ──────────────────────────────────── */}
          <div className="min-w-0 space-y-5">
            <div>
              <div
                className="group relative aspect-4/3 overflow-hidden rounded-3xl border border-[#E6E7E1] bg-[#EAF1E9]"
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEnd}
                style={{ touchAction: 'pan-y' }}
              >
                {job.images && job.images.length > 0 ? (
                  <>
                    {/* `object-contain` on a grey ground left letterbox bars around every
                        photo. A fixed 4:3 frame also stops the page reflowing when the
                        image finally loads. */}
                    <img
                      src={job.images[selectedImageIndex]}
                      alt={job.title}
                      className="size-full object-cover"
                    />

                    {job.images.length > 1 && (
                      <>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePrevImage();
                          }}
                          className="absolute left-3 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-[#0B0B0B] shadow-sm backdrop-blur-sm transition hover:bg-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/25 md:opacity-0 md:group-hover:opacity-100"
                          aria-label="Forrige bilde"
                        >
                          <ChevronLeft size={18} />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleNextImage();
                          }}
                          className="absolute right-3 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-[#0B0B0B] shadow-sm backdrop-blur-sm transition hover:bg-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/25 md:opacity-0 md:group-hover:opacity-100"
                          aria-label="Neste bilde"
                        >
                          <ChevronRight size={18} />
                        </button>

                        <span className="absolute bottom-3 right-3 rounded-full bg-[#0B0B0B]/60 px-2.5 py-1 text-[0.6875rem] font-semibold tabular-nums text-white backdrop-blur-sm">
                          {selectedImageIndex + 1} / {job.images.length}
                        </span>
                      </>
                    )}
                  </>
                ) : (
                  // No stock photo (it could be taken for the actual job): the category's
                  // colour and icon, as on the job cards.
                  <>
                    <JobTextCover job={job} showText={false} />
                    {/* The owner of a job without photos gets the way to add them right here
                        (also where the "add photos" reminder lands). */}
                    {isOwnJob && !isServiceClosed && (
                      <button
                        type="button"
                        onClick={() => navigate(`/Publish-job/${job._id}`)}
                        className="absolute bottom-4 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-2 rounded-full bg-[#2E6641] px-5 py-2.5 text-[0.875rem] font-semibold text-white shadow-sm transition hover:bg-[#255335] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/25"
                      >
                        <ImagePlus size={16} /> Legg til bilder
                      </button>
                    )}
                  </>
                )}

                {/* Coral #FF8A71 and #FF4B4B appeared nowhere else on the site. */}
                <div className="absolute left-3 top-3 z-10 flex flex-col items-start gap-1.5">
                  {job.promoted && (
                    <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-white/95 px-3 text-[0.75rem] font-semibold text-[#63665F] shadow-sm backdrop-blur-sm">
                      <Zap size={12} strokeWidth={2.4} /> Sponset
                    </span>
                  )}
                  {job.urgent && (
                    <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#122A1C] px-3 text-[0.75rem] font-semibold text-white shadow-sm">
                      <Zap size={12} strokeWidth={2.4} /> Haster
                    </span>
                  )}
                </div>

                {/* `useFavoriteToggle` was called at the top of this component and its
                    three return values went nowhere — the markup here was an empty
                    <div/> labelled "Action Buttons". A job could be saved from every
                    card in every grid, but not from its own page. */}
                {!isOwnJob && (
                  <button
                    type="button"
                    onClick={handleFavoriteClick}
                    disabled={favLoading}
                    aria-pressed={isFavorited}
                    aria-label={isFavorited ? 'Fjern fra lagrede' : 'Lagre oppdraget'}
                    className={`absolute right-3 top-3 z-10 flex size-9 items-center justify-center rounded-full bg-white/95 shadow-sm backdrop-blur-sm transition hover:bg-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/25 active:scale-95 disabled:opacity-60 ${
                      isFavorited ? 'text-[#2E6641]' : 'text-[#0B0B0B]'
                    }`}
                  >
                    <Bookmark
                      size={16}
                      strokeWidth={2}
                      className={isFavorited ? 'fill-current' : ''}
                    />
                  </button>
                )}
              </div>

              {job.images && job.images.length > 1 && (
                <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
                  {job.images.map((img: string, idx: number) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setSelectedImageIndex(idx)}
                      aria-label={`Vis bilde ${idx + 1}`}
                      aria-current={idx === selectedImageIndex ? 'true' : undefined}
                      // No fade on the others: a light photo at 65 % melted into the page and
                      // looked like an empty box. A hairline border keeps every one visible.
                      className={`size-16 shrink-0 overflow-hidden rounded-xl border bg-white transition-colors ${
                        // The one in view: a darker grey border, no ring (the scroll strip
                        // clipped the ring's offset, and green read as a second focus state).
                        idx === selectedImageIndex
                          ? 'border-[#63665F]'
                          : 'border-[#E6E7E1] hover:border-[#9B9E96]'
                      }`}
                    >
                      <img src={img} className="size-full object-cover" alt="" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Beskrivelse */}
            <section className="rounded-3xl border border-[#E6E7E1] bg-white p-5 sm:p-6">
              <h2 className="text-[0.9375rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                Om oppdraget
              </h2>
              <p className="mt-3 whitespace-pre-wrap text-[0.9375rem] leading-relaxed text-[#63665F]">
                {job.description || 'Ingen beskrivelse tilgjengelig.'}
              </p>
            </section>

            {/* Sjekkliste */}
            {job.checklist && job.checklist.length > 0 && (
              <section className="rounded-3xl border border-[#E6E7E1] bg-white p-5 sm:p-6">
                <h2 className="text-[0.9375rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                  Sjekkliste
                </h2>
                <ul className="mt-3 space-y-2.5">
                  {job.checklist.map(
                    (
                      item: {
                        text?: string;
                        checked?: boolean;
                        checkedBy?: { name?: string };
                        checkedAt: string;
                      },
                      idx: number
                    ) => (
                      <li key={idx} className="flex items-start gap-2.5">
                        <span
                          className={`mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-[0.3rem] border ${
                            item.checked
                              ? 'border-[#2E6641] bg-[#2E6641] text-white'
                              : 'border-[#D4D6CD] bg-white'
                          }`}
                        >
                          {item.checked && <CheckCircle2 size={11} strokeWidth={3} />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span
                            className={`block text-[0.875rem] leading-relaxed ${
                              item.checked ? 'text-[#9B9E96] line-through' : 'text-[#0B0B0B]'
                            }`}
                          >
                            {item.text}
                          </span>
                          {item.checkedBy && (
                            <span className="mt-0.5 block text-[0.75rem] text-[#9B9E96]">
                              Merket av {item.checkedBy.name} · {formatDate(item.checkedAt)}
                            </span>
                          )}
                        </span>
                      </li>
                    )
                  )}
                </ul>
              </section>
            )}

            {/* Detaljer */}
            <section className="rounded-3xl border border-[#E6E7E1] bg-white p-5 sm:p-6">
              <h2 className="mb-1 text-[0.9375rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                Detaljer
              </h2>
              <dl className="text-[0.875rem]">
                {[
                  { label: 'Kategori', value: job.categories?.[0] || 'Generelt' },
                  { label: 'Sted', value: job.location?.city || 'Ikke angitt' },
                  { label: 'Varighet', value: formatDuration(job.duration) },
                  {
                    label: 'Ønsket oppstart',
                    value: job.fromDate ? formatDate(job.fromDate) : null,
                  },
                  { label: 'Frist', value: job.toDate ? formatDate(job.toDate) : null },
                  { label: 'Betaling', value: job.paymentType || null },
                  // `job.experience` was rendered here, but the Service schema has no such
                  // path — the row printed "Ikke angitt" on every listing that has ever
                  // existed. `equipment` is the field the form actually collects, and it
                  // was shown nowhere.
                  { label: 'Utstyr', value: equipmentLabel(job.equipment) },
                  { label: 'Lagt ut', value: job.createdAt ? formatDate(job.createdAt) : null },
                ]
                  .filter((row) => row.value)
                  .map((row) => (
                    <div
                      key={row.label}
                      className="flex items-baseline justify-between gap-4 border-b border-[#E6E7E1] py-2.5 last:border-b-0 last:pb-0"
                    >
                      <dt className="shrink-0 text-[#63665F]">{row.label}</dt>
                      <dd className="text-right font-medium text-[#0B0B0B]">{row.value}</dd>
                    </div>
                  ))}
              </dl>
            </section>

            {/* Kart */}
            {hasCoordinates && (
              <section className="rounded-3xl border border-[#E6E7E1] bg-white p-5 sm:p-6">
                <h2 className="mb-3 text-[0.9375rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                  Hvor
                </h2>
                <div className="h-56 overflow-hidden rounded-2xl border border-[#E6E7E1]">
                  <Suspense fallback={<div className="jb-skeleton size-full" />}>
                    <MapComponent
                      coordinates={[lng, lat]}
                      circleRadius={job?.location?.radius || 1000}
                    />
                  </Suspense>
                </div>
                <p className="mt-2.5 text-[0.75rem] text-[#9B9E96]">
                  Omtrentlig plassering. Nøyaktig adresse deles når oppdraget er tildelt.
                </p>
              </section>
            )}
          </div>

          {/* ── Right: the decision panel ────────────────────────────────── */}
          <div className="min-w-0 lg:sticky lg:top-24 lg:h-fit lg:space-y-4">
            <div className="rounded-3xl border border-[#E6E7E1] bg-white p-5 sm:p-6">
              {job.status && job.status !== 'open' && job.status !== 'pending' && (
                <span
                  className={`mb-3 inline-flex h-7 items-center rounded-full px-3 text-[0.75rem] font-semibold ${
                    SERVICE_STATUS_LABELS[job.status]?.cls || 'bg-[#F4F6F0] text-[#63665F]'
                  }`}
                >
                  {SERVICE_STATUS_LABELS[job.status]?.label || statusLabel(job.status)}
                </span>
              )}

              <h1 className="text-[clamp(1.375rem,2.6vw,1.75rem)] font-bold leading-tight tracking-[-0.03em] text-[#0B0B0B]">
                {job.title || 'Uten tittel'}
              </h1>

              <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.875rem] text-[#63665F]">
                <span className="inline-flex items-center gap-1">
                  <MapPin size={13} strokeWidth={2} className="text-[#9B9E96]" />
                  {job.location?.city || 'Norge'}
                </span>
                {job.createdAt && (
                  <>
                    <span aria-hidden="true" className="text-[#9B9E96]">
                      ·
                    </span>
                    <span>{dateFormatter.toRelative(job.createdAt)}</span>
                  </>
                )}
                {job.favCount ? (
                  <>
                    <span aria-hidden="true" className="text-[#9B9E96]">
                      ·
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Bookmark size={12} strokeWidth={2} className="text-[#9B9E96]" />
                      {job.favCount} lagret
                    </span>
                  </>
                ) : null}
              </p>

              <div className="mt-5 border-t border-[#E6E7E1] pt-5">
                <p className="text-[2rem] font-bold leading-none tabular-nums tracking-[-0.04em] text-[#0B0B0B]">
                  {job.price ? job.price.toLocaleString('nb-NO') : '0'} kr
                </p>
                <p className="mt-1.5 text-[0.8125rem] text-[#63665F]">
                  {job.hourlyRate
                    ? `${job.hourlyRate.toLocaleString('nb-NO')} kr per time`
                    : job.paymentType === 'Anbud'
                      ? 'Antatt budsjett — gi ditt tilbud'
                      : 'Fastpris for hele oppdraget'}
                </p>
              </div>

              {job._id && (
                <div className="mt-5 space-y-3">
                  {projectTaken && (isOwnJob || wasAccepted) && (
                    <Link
                      to={`/oppussing/${job._id}/avtale`}
                      data-testid="job-contract-link"
                      className="flex h-12 items-center justify-center rounded-xl border border-[#2E6641] text-[14px] font-semibold text-[#2E6641] transition-colors hover:bg-[#EAF1E9]"
                    >
                      Se avtalen
                    </Link>
                  )}
                  {projectTaken && !isOwnJob && !hasRequested && (
                    <p
                      data-testid="project-taken"
                      className="rounded-2xl bg-[#F4F6F0] px-4 py-3 text-[0.8125rem] leading-relaxed text-[#63665F]"
                    >
                      Prosjektet er tatt. Kunden har valgt et tilbud.
                    </p>
                  )}
                  {job.hasActiveOrder === true && !isOwnJob && !hasRequested && (
                    <p
                      data-testid="job-has-order"
                      className="rounded-2xl bg-[#F4F6F0] px-4 py-3 text-[0.8125rem] leading-relaxed text-[#63665F]"
                    >
                      Utfører er valgt. Det er ikke mulig å søke på dette oppdraget lenger.
                    </p>
                  )}
                  {applyClosed && job.status && SERVICE_STATUS_LABELS[job.status] && (
                    <p className="rounded-2xl bg-[#F4F6F0] px-4 py-3 text-[0.8125rem] leading-relaxed text-[#63665F]">
                      {SERVICE_STATUS_LABELS[job.status].label}. Det er ikke mulig å søke på dette
                      oppdraget lenger.
                    </p>
                  )}

                  <div className={applyClosed ? 'pointer-events-none opacity-50' : ''}>
                    <JobButton
                      handleSendMessage={applyClosed ? () => {} : handleCreateOrder}
                      isClosed={applyClosed}
                      id={job._id}
                      job={job}
                      isOwnJob={isOwnJob}
                      isMsgLoading={isMessageLoading}
                      hasRequested={hasRequested}
                      wasAccepted={wasAccepted}
                      wasDeclined={wasDeclined}
                      isTimerActive={isTimerActive}
                      isRenovation={isRenovation}
                    />
                  </div>

                  {/* Only what the server promotes (open / pending); a draft showed it too. */}
                  {isOwnJob && ['open', 'pending'].includes(job.status) && (
                    <PromoteJobCard
                      jobId={job._id}
                      promoted={job.promoted}
                      promotedUntil={job.promotedUntil}
                    />
                  )}

                  {isAuth &&
                    includedContactLimit !== undefined &&
                    includedContactsUsed !== undefined &&
                    includedContactsRemaining !== undefined && (
                      <p
                        data-testid="contact-usage-summary"
                        className="rounded-xl bg-[#F4F6F0] px-4 py-3 text-sm text-[#63665F]"
                      >
                        Kontakter denne perioden: {includedContactsUsed} brukt av{' '}
                        {includedContactLimit}
                        {' · '}
                        {includedContactsRemaining} igjen
                      </p>
                    )}

                  {isTimerActive && (
                    <div className="rounded-2xl bg-[#F4F6F0] px-4 py-3.5">
                      <p className="text-[0.875rem] font-semibold text-[#0B0B0B]">
                        Åpner for deg om {timeLeft}
                      </p>
                      <p className="mt-1 text-[0.8125rem] leading-relaxed text-[#63665F]">
                        Med Plus eller Pro slipper du ventetiden.{' '}
                        <button
                          onClick={() => navigate('/membership')}
                          className="font-semibold text-[#2E6641] underline-offset-[3px] hover:underline"
                        >
                          Se planer
                        </button>
                      </p>
                    </div>
                  )}

                  {/* The page where someone decides to commit had no mention of the
                      protection that makes committing safe. */}
                  {/* Not on a direct-payment job: SafePay does not cover it. */}
                  {!isServiceClosed && !isOwnJob && jobUsesSafePay && (
                    <p className="flex items-start gap-2 text-[0.75rem] leading-relaxed text-[#63665F]">
                      <ShieldCheck
                        size={14}
                        strokeWidth={2.2}
                        className="mt-px shrink-0 text-[#2E6641]"
                      />
                      Betalingen sikres med SafePay og utbetales først når arbeidet er godkjent.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Oppdragsgiver */}
            <div className="mt-4 rounded-3xl border border-[#E6E7E1] bg-white p-5 sm:p-6 lg:mt-0">
              <h2 className="mb-3.5 text-[0.9375rem] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                Oppdragsgiver
              </h2>
              <button
                type="button"
                onClick={() => job.userId?._id && navigate(`/profile/${job.userId._id}`)}
                disabled={!job.userId?._id}
                className="flex w-full items-center gap-3 rounded-2xl text-left transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#2E6641]/15"
              >
                <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#EAF1E9] text-[1rem] font-semibold text-[#2E6641]">
                  {job.userId?.avatarUrl ? (
                    <img src={job.userId.avatarUrl} alt="" className="size-full object-cover" />
                  ) : (
                    (job.userId?.name?.charAt(0) || '?').toUpperCase()
                  )}
                </span>

                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[0.9375rem] font-semibold text-[#0B0B0B]">
                      {job.userId?.role === 'company' && job.userId?.companyName
                        ? job.userId.companyName
                        : job.userId?.name || 'Ukjent'}
                    </span>
                    {job.userId?.role === 'company' && (
                      <span className="rounded-full bg-[#F4F6F0] px-2 py-0.5 text-[0.625rem] font-bold uppercase tracking-wider text-[#63665F]">
                        Bedrift
                      </span>
                    )}
                    {job.userId?.verified && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#EAF1E9] px-2 py-0.5 text-[0.625rem] font-bold uppercase tracking-wider text-[#2E6641]">
                        <ShieldCheck size={9} strokeWidth={3} /> Verifisert
                      </span>
                    )}
                  </span>

                  {job.userId?.role === 'company' && job.userId?.orgNumber && (
                    <span className="mt-0.5 block text-[0.75rem] text-[#9B9E96]">
                      Org.nr {job.userId.orgNumber}
                    </span>
                  )}

                  <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.8125rem] text-[#63665F]">
                    {/* Was `averageRating || '0'` — a hard zero shown as a score for
                        anyone who had simply never been rated. */}
                    {job.userId?.averageRating > 0 ? (
                      <span className="inline-flex items-center gap-1">
                        <Star size={12} strokeWidth={2} className="fill-[#2E6641] text-[#2E6641]" />
                        {job.userId.averageRating}
                      </span>
                    ) : (
                      <span className="text-[#9B9E96]">Ingen vurderinger ennå</span>
                    )}
                    {job.userId?.completedJobs > 0 && (
                      <span className="inline-flex items-center gap-1">
                        <CheckCircle2 size={12} strokeWidth={2} className="text-[#2E6641]" />
                        {job.userId.completedJobs} fullførte
                      </span>
                    )}
                  </span>
                </span>

                <ChevronRight size={17} className="shrink-0 text-[#9B9E96]" />
              </button>
            </div>

            {/* Del / rapporter */}
            <div className="mt-4 flex gap-2 lg:mt-0">
              <button
                onClick={handleShare}
                className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-full border border-[#E6E7E1] bg-white text-[0.875rem] font-medium text-[#0B0B0B] transition-colors hover:border-[#2E6641]/45 hover:text-[#2E6641]"
              >
                <Share2 size={15} strokeWidth={2} /> Del
              </button>
              {!isOwnJob && (
                <button
                  onClick={() => {
                    if (!isAuth) {
                      toast.error('Logg inn for å rapportere annonsen');
                      navigate('/login');
                      return;
                    }
                    setIsReportModalOpen(true);
                  }}
                  className="inline-flex h-10 flex-1 items-center justify-center rounded-full text-[0.875rem] font-medium text-[#63665F] transition-colors hover:text-[#0B0B0B]"
                >
                  Rapporter
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Recommended Jobs Section */}
        <div className="mt-14 border-t border-[#E6E7E1] pt-10">
          <div className="mb-6">
            <h2 className="text-[clamp(1.25rem,2.4vw,1.625rem)] font-bold tracking-[-0.03em] text-[#0B0B0B]">
              Lignende oppdrag
            </h2>
            <p className="mt-1 text-[0.875rem] text-[#63665F]">Samme kategori, mest like først</p>
          </div>
          <RelatedJobs
            currentJobId={job?._id}
            viewerId={currentUser?._id ?? null}
            appliedJobIds={
              new Set(
                (jobRequests ?? [])
                  .filter(
                    (req) =>
                      req.customerId?._id === currentUser?._id &&
                      (req.status === 'pending' || req.status === 'accepted')
                  )
                  .map((req) => req.serviceId?._id)
                  .filter(Boolean)
              )
            }
          />
        </div>
      </div>

      {/* Canonical frontend URL so WhatsApp/Facebook fetch OG tags from the nginx-routed preview route */}
      <ShareModal
        isOpen={isShareModalOpen}
        onClose={() => setIsShareModalOpen(false)}
        url={id ? listingUrl(id) : ''}
        title={job.title || 'Jobblo Oppdrag'}
      />

      <UpgradeModal
        isOpen={isUpgradeModalOpen}
        onClose={() => setIsUpgradeModalOpen(false)}
        {...upgradeInfo}
      />

      {isRenovation ? (
        <RenovationOfferModal
          isOpen={isOrderModalOpen}
          onClose={() => setIsOrderModalOpen(false)}
          onConfirm={(offer, message) => handleOrderSubmit(message, false, offer)}
          isLoading={createJobRequestMutation.isPending}
          jobTitle={job.title}
        />
      ) : (
        <OrderRequestModal
          isOpen={isOrderModalOpen}
          onClose={() => setIsOrderModalOpen(false)}
          onConfirm={handleOrderSubmit}
          isLoading={createJobRequestMutation.isPending}
          jobTitle={job.title}
          offerSafePayChoice={!jobUsesSafePay}
          payoutReady={connectStatusQuery.data?.payoutReady === true}
        />
      )}

      {isConnectRequiredModalOpen && (
        <div
          className="fixed inset-0 z-[10001] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          onClick={() => setIsConnectRequiredModalOpen(false)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="connect-required-title"
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <h2 id="connect-required-title" className="text-lg font-bold text-[#0B0B0B]">
                Stripe Connect må fullføres
              </h2>
              <button
                type="button"
                onClick={() => setIsConnectRequiredModalOpen(false)}
                aria-label="Lukk"
                className="rounded-lg p-1 text-[#63665F] hover:bg-[#F4F6F0]"
              >
                <X size={18} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-[#63665F]">
              Du må fullføre og verifisere Stripe Connect-kontoen din før du kan sende forespørsler
              eller starte oppdrag.
            </p>
            {connectStatusQuery.isError && (
              <p className="mt-2 text-sm text-[#B4453A]">
                Stripe Connect-status kan ikke bekreftes akkurat nå. Prøv igjen senere.
              </p>
            )}
            <button
              type="button"
              onClick={() => navigate('/settings/payout')}
              className="mt-5 w-full rounded-xl bg-[#2F7E47] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#266b3c]"
            >
              Fullfør Stripe Connect
            </button>
          </section>
        </div>
      )}

      <ReportJobModal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        onSubmit={submitReportMutation.mutate}
        isLoading={submitReportMutation.isPending}
        jobTitle={job.title}
      />
    </div>
  );
};

export default JobListingDetailPage;
