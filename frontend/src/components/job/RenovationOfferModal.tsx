import { useEffect, useState } from 'react';
import { Send, X } from 'lucide-react';
import { DateField } from './DateField';
import { Spinner } from '../Ui/Spinner';
import type { OfferInput } from '../../api/orderAPI';
import { AGREEMENT_NOTICE } from '../../features/renovation/renovationAPI';
import { inDays, isoDay } from '../../utils/localDay';

const digits = (value: string) => value.replace(/\D/g, '');

const MAX_VALID_DAYS = 90; // the server's limit for how long an offer may stand
const MAX_INCLUDES = 2000;
const FIELD =
  'w-full rounded-xl border border-gray-200 px-4 py-3 text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-[#2F7E47] focus:border-transparent';
const LABEL = 'block text-sm font-medium text-gray-700 mb-1.5';

/**
 * A business's offer on a renovation project (renovation PDF section 10): price, what is
 * included, start date, duration and how long it is valid, plus an optional message. It opens
 * a chat with the customer and uses one contact, like any application.
 */
export default function RenovationOfferModal({
  isOpen,
  onClose,
  onConfirm,
  isLoading,
  jobTitle,
}: {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (offer: OfferInput, message?: string) => void;
  isLoading?: boolean;
  jobTitle?: string;
}) {
  const [price, setPrice] = useState('');
  // Consumer prices are normally quoted with VAT: the default, changed when it is without.
  const [vatIncluded, setVatIncluded] = useState(true);
  const [includes, setIncludes] = useState('');
  const [startDate, setStartDate] = useState('');
  const [durationDays, setDurationDays] = useState('');
  const [validUntil, setValidUntil] = useState(() => isoDay(inDays(14)));
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  // A field being edited clears the last "fill this in" message.
  const edit = (set: (value: string) => void) => (value: string) => {
    setError('');
    set(value);
  };

  const submit = () => {
    const offer = {
      price: Number(price),
      vatIncluded,
      includes: includes.trim(),
      startDate,
      durationDays: Number(durationDays),
      validUntil,
    };
    if (!offer.price) return setError('Oppgi en pris.');
    if (!offer.includes) return setError('Beskriv hva som er inkludert i prisen.');
    if (!startDate) return setError('Velg en oppstartsdato.');
    if (!offer.durationDays) return setError('Oppgi hvor mange dager jobben tar.');
    if (!validUntil) return setError('Velg hvor lenge tilbudet gjelder.');
    setError('');
    onConfirm(offer, message.trim() || undefined);
  };

  return (
    <div
      className="fixed inset-0 z-10000 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="renovation-offer-title"
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1 flex items-center justify-between">
          <h2 id="renovation-offer-title" className="text-lg font-bold text-gray-900">
            Send tilbud
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Lukk"
            className="rounded-lg p-1 transition-colors hover:bg-gray-100"
          >
            <X size={20} className="text-gray-500" />
          </button>
        </div>
        {jobTitle && <p className="mb-4 text-sm font-medium text-gray-700">{jobTitle}</p>}

        <div className="space-y-4">
          <label className="block">
            <span className={LABEL}>Pris for hele jobben (kr)</span>
            <input
              inputMode="numeric"
              value={price ? Number(price).toLocaleString('nb-NO') : ''}
              onChange={(e) => edit(setPrice)(digits(e.target.value).slice(0, 9))}
              placeholder="F.eks. 250 000"
              className={FIELD}
            />
          </label>
          <div role="radiogroup" aria-label="Mva" className="-mt-2 flex flex-wrap gap-2">
            {(
              [
                [true, 'Inkl. mva.'],
                [false, 'Eks. mva.'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={label}
                type="button"
                role="radio"
                aria-checked={vatIncluded === value}
                onClick={() => setVatIncluded(value)}
                className={`rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${
                  vatIncluded === value
                    ? 'border-[#2F7E47] bg-[#EAF1E9] text-[#2F7E47]'
                    : 'border-gray-200 text-gray-600 hover:border-[#2F7E47]/50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="block">
            <span className={LABEL}>Hva er inkludert</span>
            <textarea
              value={includes}
              onChange={(e) => edit(setIncludes)(e.target.value)}
              maxLength={MAX_INCLUDES}
              rows={4}
              placeholder="Arbeid, materialer, fagfolk, rydding og bortkjøring …"
              className={`${FIELD} resize-none`}
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <DateField
              label="Oppstart"
              value={startDate}
              onChange={edit(setStartDate)}
              from={inDays(0)}
              to={inDays(730)}
            />
            <label className="block">
              <span className={LABEL}>Varighet (dager)</span>
              <input
                inputMode="numeric"
                value={durationDays}
                onChange={(e) => edit(setDurationDays)(digits(e.target.value).slice(0, 3))}
                placeholder="F.eks. 21"
                className={FIELD}
              />
            </label>
          </div>
          <DateField
            label="Tilbudet gjelder til"
            value={validUntil}
            onChange={edit(setValidUntil)}
            from={inDays(0)}
            to={inDays(MAX_VALID_DAYS)}
          />
          <label className="block">
            <span className={LABEL}>
              Melding til kunden <span className="font-normal text-gray-400">(valgfritt)</span>
            </span>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={500}
              rows={3}
              className={`${FIELD} resize-none`}
            />
          </label>
        </div>

        <p className="mt-4 text-xs text-gray-500">
          Å sende et tilbud bruker én kontakt. Kunden ser tilbudet ved siden av budsjettet sitt og
          Jobblos prisanslag, og kan stille spørsmål i chatten.
        </p>
        <p className="mt-2 rounded-xl bg-[#F4F6F0] p-3 text-xs leading-relaxed text-[#63665F]">
          {AGREEMENT_NOTICE}
        </p>
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-600">
            {error}
          </p>
        )}

        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            className="flex-1 rounded-xl border border-gray-200 px-4 py-3 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50"
          >
            Avbryt
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={isLoading}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#2F7E47] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#266b3c] disabled:opacity-50"
          >
            {isLoading ? (
              <Spinner size={18} label={null} />
            ) : (
              <>
                <Send size={16} />
                Send tilbud
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
