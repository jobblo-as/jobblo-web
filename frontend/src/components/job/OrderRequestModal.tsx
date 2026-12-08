import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Send, ShieldCheck, X } from 'lucide-react';
import { Spinner } from '../Ui/Spinner';
import { Switch } from '../Ui/switch';

interface OrderRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The message, and whether the applicant asks to be paid through SafePay. */
  onConfirm: (message: string | undefined, wantsSafePay: boolean) => void;
  isLoading?: boolean;
  jobTitle?: string;
  /**
   * The job's owner chose to pay directly: the applicant may still ask for SafePay
   * ("Jeg ønsker SafePay"). When the job already uses SafePay there is nothing to choose.
   */
  offerSafePayChoice?: boolean;
  /**
   * The applicant's own Stripe payout (the job page's connect status): shown when SafePay is in
   * play, so the person doing the job knows what getting paid needs (Abdi's payments task 1).
   */
  payoutReady?: boolean;
}

// The job page checks the payout before opening this dialog on a SafePay job, and again before
// sending a request that asks for SafePay; this only tells the applicant where they stand.
const OrderRequestModal: React.FC<OrderRequestModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  isLoading,
  jobTitle,
  offerSafePayChoice = false,
  payoutReady = false,
}) => {
  const [message, setMessage] = useState('');
  const [wantsSafePay, setWantsSafePay] = useState(false);

  // Ctrl/Cmd+Enter bypassed the disabled button, and two presses before the parent's
  // isLoading re-rendered sent two applications. Held briefly, then released (a refused
  // submit that never sets isLoading must not lock the dialog).
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = () => {
    if (isLoading || submittingRef.current) return;
    submittingRef.current = true;
    setTimeout(() => {
      submittingRef.current = false;
    }, 1500);
    onConfirm(message.trim() || undefined, offerSafePayChoice && wantsSafePay);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      handleSubmit();
    }
  };

  return (
    <div
      className="fixed inset-0 z-10000 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="order-request-title"
        className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 animate-in zoom-in-95 fade-in duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 id="order-request-title" className="text-lg font-bold text-gray-900">
            Send forespørsel
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Lukk"
            autoFocus
            className="p-1 rounded-lg hover:bg-gray-100 transition-colors"
          >
            <X size={20} className="text-gray-500" />
          </button>
        </div>

        {jobTitle && (
          <p className="text-sm text-gray-500 mb-4">
            <span className="font-medium text-gray-700">{jobTitle}</span>
          </p>
        )}

        <div className="mb-4">
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Melding til leverandøren <span className="text-gray-400 font-normal">(valgfritt)</span>
          </label>
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Skriv en melding til leverandøren..."
            rows={4}
            maxLength={500}
            className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-[#2F7E47] focus:border-transparent resize-none transition-all"
          />
          <div className="mt-1 flex justify-between gap-3 text-xs text-gray-400">
            <span>Uten melding starter chatten først når forespørselen er godkjent.</span>
            <span>{message.length}/500</span>
          </div>
        </div>

        {offerSafePayChoice && (
          <label
            htmlFor="wants-safepay-switch"
            className="mb-5 flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-[#E6E7E1] p-4"
          >
            <span>
              <span className="flex items-center gap-1.5 text-sm font-semibold text-[#0B0B0B]">
                <ShieldCheck size={16} className="text-[#2F7E47]" /> Jeg ønsker SafePay
              </span>
              <span className="mt-0.5 block text-xs text-[#63665F]">
                Oppdragsgiveren har valgt direkte betaling. Ber du om SafePay, ser oppdragsgiveren
                det når hen velger.
              </span>
            </span>
            <Switch
              id="wants-safepay-switch"
              aria-label="Jeg ønsker SafePay"
              checked={wantsSafePay}
              onCheckedChange={setWantsSafePay}
              className="mt-0.5"
            />
          </label>
        )}

        {(!offerSafePayChoice || wantsSafePay) && (
          <div
            data-testid="provider-payout-note"
            className="mb-5 rounded-xl bg-[#F4F6F0] p-4 text-sm text-[#30332F]"
          >
            <p>For å motta SafePay-betalinger må du ha satt opp utbetaling.</p>
            {payoutReady ? (
              <p className="mt-2 flex items-center gap-1.5 font-medium text-[#2E6641]">
                <CheckCircle2 size={15} aria-hidden /> Utbetaling er satt opp. Du får pengene når
                jobben er godkjent.
              </p>
            ) : (
              <Link
                to="/settings/payout"
                className="mt-2 inline-flex font-semibold text-[#2E6641] underline"
              >
                Sett opp utbetaling
              </Link>
            )}
          </div>
        )}

        <div className="flex gap-3">
          <button
            onClick={onClose}
            disabled={isLoading}
            className="flex-1 px-4 py-3 border border-gray-200 rounded-xl text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50"
          >
            Avbryt
          </button>
          <button
            onClick={handleSubmit}
            disabled={isLoading}
            className="flex-1 px-4 py-3 bg-[#2F7E47] text-white rounded-xl text-sm font-semibold hover:bg-[#266b3c] transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {isLoading ? (
              <Spinner size={18} label={null} />
            ) : (
              <>
                <Send size={16} />
                Send forespørsel
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default OrderRequestModal;
