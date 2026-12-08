import { useState } from 'react';
import { Cookie } from 'lucide-react';
import { getCookieConsent, setCookieConsent } from '../../../utils/cookieConsent';

/**
 * The consent can be changed here. The "Administrer preferanser" button did nothing, so a
 * choice made in the banner could never be taken back.
 */
export const CookiesView = () => {
  const [consent, setConsent] = useState(getCookieConsent);

  const choose = (value: 'accepted' | 'rejected') => {
    const wasAccepted = consent === 'accepted';
    setCookieConsent(value);
    setConsent(value);
    // Ads already loaded on this page stay until it reloads: reload to drop them.
    if (wasAccepted && value === 'rejected') window.location.reload();
  };

  return (
    <section className="flex flex-col gap-6 max-w-2xl bg-gray-50 p-6 rounded-3xl border border-gray-100">
      <div className="flex gap-4 items-start">
        <div className="p-3 bg-white rounded-2xl shadow-sm text-amber-500">
          <Cookie size={24} />
        </div>
        <div>
          <h3 className="text-lg font-bold text-gray-900 mb-1">
            Innstillinger for informasjonskapsler
          </h3>
          <p className="text-sm text-gray-600 leading-relaxed mb-2">
            Nødvendige informasjonskapsler brukes alltid. Med ditt samtykke bruker vi dem også til
            statistikk og annonser.
          </p>
          <p
            data-testid="cookie-consent-state"
            className="text-sm font-semibold text-gray-900 mb-4"
          >
            {consent === 'accepted'
              ? 'Du har godtatt alle informasjonskapsler.'
              : consent === 'rejected'
                ? 'Du bruker bare nødvendige informasjonskapsler.'
                : 'Du har ikke valgt ennå.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={consent === 'accepted'}
              onClick={() => choose('accepted')}
              className="bg-white hover:bg-gray-50 text-gray-900 font-bold px-4 py-2 rounded-xl shadow-sm border border-gray-200 transition-colors disabled:opacity-50"
            >
              Godta alle
            </button>
            <button
              type="button"
              disabled={consent === 'rejected'}
              onClick={() => choose('rejected')}
              className="bg-white hover:bg-gray-50 text-gray-900 font-bold px-4 py-2 rounded-xl shadow-sm border border-gray-200 transition-colors disabled:opacity-50"
            >
              Bare nødvendige
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
