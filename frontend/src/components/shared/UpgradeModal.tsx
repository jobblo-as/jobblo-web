import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { useStripeMutation } from '../../features/jobDetail/hook';
import {
  cancelExtraContactPayment,
  resumeExtraContactPayment,
  type ExtraContactsOffer,
} from '../../api/stripeAPI';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
  AlertDialogOverlay,
} from '../Ui/alert-dialog';
import { useOnPageRestore } from '../../hooks/useOnPageRestore';

/**
 * Server answer to "can this user buy (or, for cooldown, use) an extra contact now?": the
 * contacts page's offer, plus `cooldown` from a refused application.
 */
export type ExtraContactOffer = Omit<ExtraContactsOffer, 'reason'> & {
  reason: ExtraContactsOffer['reason'] | 'cooldown';
};

const serverMessage = (err: unknown) =>
  (err as { response?: { data?: { message?: string } } })?.response?.data?.message;

interface UpgradeModalProps {
  isOpen: boolean;
  onClose: () => void;
  message?: string;
  limit?: number;
  usage?: number;
  perContactPrice?: number;
  /** The job being applied to; required to buy an extra contact for it. */
  serviceId?: string;
  extraContact?: ExtraContactOffer;
}

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString('nb-NO', { weekday: 'short', hour: '2-digit', minute: '2-digit' });

export const UpgradeModal: React.FC<UpgradeModalProps> = ({
  isOpen,
  onClose,
  message,
  limit,
  usage,
  serviceId,
  extraContact,
}) => {
  const navigate = useNavigate();
  const [buying, setBuying] = useState(false);
  // An unpaid checkout blocks a new one (scan3 W-7): pay it, or end it and buy again here.
  const [openCheckoutBusy, setOpenCheckoutBusy] = useState<'resume' | 'cancel' | null>(null);
  const [checkoutEnded, setCheckoutEnded] = useState(false);
  const extraContactMutation = useStripeMutation();
  useOnPageRestore(() => {
    setBuying(false);
    setOpenCheckoutBusy(null);
  });
  // A later opening reads the server's fresh offer again.
  useEffect(() => {
    if (!isOpen) setCheckoutEnded(false);
  }, [isOpen]);

  if (!isOpen) return null;

  const buyExtraContact = async () => {
    if (!serviceId) return;
    setBuying(true);
    try {
      const data = await extraContactMutation.mutateAsync({ serviceId });
      window.location.assign(data.url);
    } catch (err) {
      toast.error(serverMessage(err) || 'Kunne ikke starte betalingen. Prøv igjen.');
      setBuying(false);
    }
  };

  /** The open checkout ended one way or the other: paid (apply now) or expired (buy again). */
  const checkoutSettled = (status?: string) => {
    if (status === 'paid' || status === 'consumed') {
      toast.success('Ekstra kontakt er betalt. Send forespørselen nå.');
      onClose();
      return;
    }
    toast('Betalingen er avsluttet. Du kan kjøpe på nytt.');
    setCheckoutEnded(true);
  };
  const resumeCheckout = async () => {
    setOpenCheckoutBusy('resume');
    try {
      const data = await resumeExtraContactPayment();
      if (data.url) return window.location.assign(data.url);
      checkoutSettled(data.status);
    } catch (err) {
      toast.error(serverMessage(err) || 'Kunne ikke åpne betalingen. Prøv igjen.');
    }
    setOpenCheckoutBusy(null);
  };
  const cancelCheckout = async () => {
    setOpenCheckoutBusy('cancel');
    try {
      checkoutSettled((await cancelExtraContactPayment()).status);
    } catch (err) {
      toast.error(serverMessage(err) || 'Kunne ikke avbryte betalingen. Prøv igjen.');
    }
    setOpenCheckoutBusy(null);
  };
  const checkoutOpen = extraContact?.reason === 'checkout_open' && !checkoutEnded;
  const canBuy = (extraContact?.available || checkoutEnded) && !!serviceId;

  const extraNote =
    extraContact?.reason === 'cooldown' && extraContact.unlockAt
      ? `Neste ekstra kontakt åpner ${formatTime(extraContact.unlockAt)}.`
      : extraContact?.reason === 'period_limit_reached'
        ? `Du har kjøpt alle ${extraContact.maxPerPeriod} ekstra kontakter denne perioden.`
        : checkoutOpen
          ? 'Du har en åpen betaling for ekstra kontakter som ikke er fullført. Fortsett betalingen, eller avbryt den for å kjøpe på nytt.'
          : null;

  return (
    <AlertDialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogOverlay onClick={onClose} />
      <AlertDialogContent className="dark bg-zinc-950 border-zinc-800 max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-zinc-100 text-xl">
            Oppgrader for mer tilgang
          </AlertDialogTitle>
          <AlertDialogDescription className="text-zinc-400">
            {message || 'Du har nådd din månedlige grense for kontakter.'}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-4 my-4">
          {limit !== undefined && (
            <div className="p-4 bg-zinc-900/50 rounded-xl border border-zinc-800/50">
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-zinc-500 uppercase tracking-wider">Din bruk</span>
                <span className="text-zinc-300 font-medium">
                  {usage} / {limit} kontakter
                </span>
              </div>
              <div className="w-full bg-zinc-800 rounded-full h-1.5">
                <div
                  className="bg-custom-green h-1.5 rounded-full transition-all duration-500"
                  style={{ width: '100%' }}
                ></div>
              </div>
            </div>
          )}

          {extraNote && (
            <p data-testid="extra-contact-note" className="text-sm text-zinc-300">
              {extraNote}
            </p>
          )}

          <div className="space-y-3 text-sm text-zinc-300">
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 rounded-full bg-custom-green" />
              <span>Flere kontakter hver måned</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 rounded-full bg-custom-green" />
              <span>Se nøyaktig posisjon med en gang</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 rounded-full bg-custom-green" />
              <span>Prioritert synlighet for dine søknader</span>
            </div>
          </div>
        </div>

        <AlertDialogFooter className="flex flex-col gap-2 sm:flex-col sm:space-x-0">
          {checkoutOpen && (
            <>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault();
                  void resumeCheckout();
                }}
                disabled={openCheckoutBusy !== null}
                className="w-full bg-custom-green text-white hover:opacity-90 font-bold h-11 rounded-xl"
              >
                {openCheckoutBusy === 'resume' ? 'Åpner betaling…' : 'Fortsett betalingen'}
              </AlertDialogAction>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault();
                  void cancelCheckout();
                }}
                disabled={openCheckoutBusy !== null}
                className="w-full bg-zinc-800 text-zinc-100 hover:bg-zinc-700 font-bold h-11 rounded-xl"
              >
                {openCheckoutBusy === 'cancel' ? 'Avbryter…' : 'Avbryt betalingen'}
              </AlertDialogAction>
            </>
          )}
          {canBuy && !checkoutOpen && extraContact && (
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void buyExtraContact();
              }}
              disabled={buying}
              className="w-full bg-custom-green text-white hover:opacity-90 font-bold h-11 rounded-xl"
            >
              {buying ? 'Åpner betaling…' : `Kjøp 1 ekstra kontakt – ${extraContact.priceNok} kr`}
            </AlertDialogAction>
          )}
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              navigate('/membership');
              onClose();
            }}
            className="w-full bg-zinc-100 text-zinc-900 hover:bg-zinc-200 font-bold h-11 rounded-xl"
          >
            Se alle abonnementer
          </AlertDialogAction>

          <AlertDialogCancel
            onClick={onClose}
            className="w-full bg-transparent text-zinc-500 border-none hover:text-zinc-300 h-11"
          >
            Kanskje senere
          </AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
