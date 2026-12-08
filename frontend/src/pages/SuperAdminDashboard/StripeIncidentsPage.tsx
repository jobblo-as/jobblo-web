import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import {
  downloadStripeIncidentEvidence,
  fetchStripeIncidents,
  runStripeIncidentAction,
  type StripeIncident,
  type StripeIncidentAction,
} from '../../api/admin/stripeIncidents';
import { AdminPageHeader } from '../../components/admin';
import { ErrorState, Section } from '../../components/developer/kit';
import { Button } from '../../components/developer/ui/button';

/**
 * Stripe-hendelser: bank chargebacks and duplicate payments that wait for an admin. A dispute
 * on an order with an open chargeback cannot be resolved (409 "Avgjør den under
 * Stripe-hendelser"), and these actions existed only as API routes, so such a dispute could
 * never be finished from the dashboard. The server decides which action fits; its refusal
 * is shown as is. Unknown payments and Stripe refunds have no money action here: they are
 * checked in Stripe and closed with «Marker som kontrollert» (an unknown payment only once it
 * is refunded; until then the customer cannot pay that order again).
 */

const KIND: Record<string, string> = {
  charge_dispute: 'Chargeback (bankreklamasjon)',
  duplicate_payment: 'Dobbel betaling',
  charge_refund: 'Refusjon i Stripe',
  refund: 'Refusjon i Stripe',
  unmatched: 'Ukjent betaling',
};

/** No money action of their own: checked in Stripe, then closed (scan3 A-2). */
const REVIEWABLE: StripeIncident['kind'][] = ['unmatched', 'refund', 'charge_refund'];

/** Stripe's chargeback states in Norwegian (they were shown raw, e.g. needs_response). */
const DISPUTE_STATUS: Record<string, string> = {
  warning_needs_response: 'Varsel: svar trengs',
  warning_under_review: 'Varsel: under vurdering',
  warning_closed: 'Varsel lukket',
  needs_response: 'Svar trengs (last opp bevis i Stripe)',
  under_review: 'Banken vurderer saken',
  won: 'Vunnet',
  lost: 'Tapt',
  prevented: 'Avverget',
};

const ERRORS: Record<string, string> = {
  chargeback_not_final_or_mismatched:
    'Chargebacken er ikke tapt ennå, eller beløpet stemmer ikke med Stripe.',
  chargeback_not_final_or_partial:
    'Chargebacken er ikke tapt ennå, eller den gjelder bare en del av betalingen.',
  chargeback_payment_verification_failed: 'Betalingen kunne ikke bekreftes i Stripe.',
  chargeback_transfer_not_found: 'Fant ingen overføring til utføreren i Stripe.',
  chargeback_transfer_mismatch: 'Overføringen i Stripe stemmer ikke med utbetalingen.',
  chargeback_recovery_in_progress:
    'En annen henting pågår allerede. Vent litt og last inn på nytt.',
  chargeback_recovery_exceeds_incident: 'Beløpet er større enn det som gjenstår å hente.',
  invalid_recovery_request: 'Sjekk beløpet og begrunnelsen.',
  invalid_close_request: 'Skriv en begrunnelse på minst 8 tegn.',
  direct_charge_not_applicable:
    'Betalingen ble belastet utførerens egen Stripe-konto. Stripe håndterer dette der.',
  incident_payment_mismatch: 'Betalingen stemmer ikke med ordren. Sjekk i Stripe.',
  duplicate_charge_missing: 'Fant ikke den doble belastningen i Stripe.',
  duplicate_charge_verification_failed: 'Den doble betalingen kunne ikke bekreftes i Stripe.',
  chargeback_transfer_exists:
    'Utføreren har allerede fått pengene. Bruk «Hent tilbake fra utfører».',
  chargeback_not_closable: 'Chargebacken kan ikke lukkes slik (ikke tapt, eller allerede avstemt).',
  chargeback_not_recoverable: 'Det finnes ingen overføring å hente tilbake for denne chargebacken.',
  chargeback_payment_mismatch: 'Betalingen stemmer ikke med ordren. Sjekk i Stripe.',
  incident_already_reconciled: 'Hendelsen er allerede avstemt.',
  incident_not_found: 'Hendelsen finnes ikke lenger.',
};

const kr = (minor?: number) =>
  typeof minor === 'number' ? `${(minor / 100).toLocaleString('nb-NO')} kr` : '—';

function errorText(err: unknown) {
  const data = (err as { response?: { data?: { code?: string; message?: string } } })?.response
    ?.data;
  return (data?.code && ERRORS[data.code]) || data?.message || 'Handlingen mislyktes.';
}

function IncidentCard({ incident }: { incident: StripeIncident }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [amountKr, setAmountKr] = useState(
    typeof incident.amount === 'number' ? String(incident.amount / 100) : ''
  );
  const run = useMutation({
    mutationFn: (body: StripeIncidentAction) => runStripeIncidentAction(incident._id, body),
    onSuccess: () => {
      toast.success('Hendelsen er avstemt.');
      qc.invalidateQueries({ queryKey: ['admin-stripe-incidents'] });
      qc.invalidateQueries({ queryKey: ['admin'] });
    },
    onError: (err) => toast.error(errorText(err)),
  });
  const evidence = useMutation({
    mutationFn: () => downloadStripeIncidentEvidence(incident._id),
    onError: () => toast.error('Kunne ikke lage dokumentasjonen.'),
  });
  const reasonOk = reason.trim().length >= 8;
  const amountMinor = Math.round(Number(amountKr.replace(',', '.')) * 100);
  const confirmThen = (text: string, body: StripeIncidentAction) => {
    if (window.confirm(text)) run.mutate(body);
  };
  const order = incident.orderId;

  return (
    <div className="rounded-xl border p-4" data-testid="stripe-incident">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-semibold">{KIND[incident.kind] ?? incident.kind}</p>
        <p className="text-xs text-muted-foreground">
          {new Date(incident.createdAt).toLocaleString('nb-NO')} ·{' '}
          {incident.livemode ? 'Live' : 'Test'}
        </p>
      </div>
      <dl className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
        <div>
          <dt className="inline text-muted-foreground">Beløp: </dt>
          <dd className="inline">{kr(incident.amount)}</dd>
        </div>
        {incident.disputeStatus && (
          <div>
            <dt className="inline text-muted-foreground">Status i Stripe: </dt>
            <dd className="inline">
              {DISPUTE_STATUS[incident.disputeStatus] ?? incident.disputeStatus}
            </dd>
          </div>
        )}
        {order && (
          <div>
            <dt className="inline text-muted-foreground">Ordre: </dt>
            <dd className="inline">
              <Link className="underline" to={`/dashboard/safepay/${order._id}`}>
                {order._id.slice(-8).toUpperCase()}
              </Link>{' '}
              ({order.status}, {order.paymentStatus})
            </dd>
          </div>
        )}
        {incident.reason && (
          <div className="sm:col-span-2 text-muted-foreground">{incident.reason}</div>
        )}
      </dl>

      {REVIEWABLE.includes(incident.kind) && (
        <div className="mt-3 space-y-2">
          {incident.kind === 'unmatched' && incident.paymentIntentId && (
            <p className="text-sm text-muted-foreground" data-testid="incident-unmatched-hint">
              Kunden er belastet, men betalingen kunne ikke knyttes til ordren. Refunder{' '}
              <code>{incident.paymentIntentId}</code> i Stripe først. Til hendelsen er kontrollert
              kan kunden ikke betale ordren på nytt.
            </p>
          )}
          <label className="block text-sm">
            Hva er kontrollert (minst 8 tegn)
            <textarea
              className="mt-1 w-full rounded-md border bg-background p-2 text-sm"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <Button
            size="sm"
            variant="outline"
            disabled={run.isPending || !reasonOk}
            onClick={() => run.mutate({ action: 'mark-reviewed', note: reason.trim() })}
          >
            Marker som kontrollert
          </Button>
        </div>
      )}

      {incident.kind === 'duplicate_payment' && (
        <Button
          className="mt-3"
          size="sm"
          disabled={run.isPending}
          onClick={() =>
            confirmThen('Refundere den doble betalingen til kunden?', {
              action: 'refund-duplicate',
            })
          }
        >
          Refunder dobbel betaling
        </Button>
      )}

      {incident.kind === 'charge_dispute' && (
        <div className="mt-3 space-y-2">
          <div>
            <Button
              size="sm"
              variant="outline"
              disabled={evidence.isPending}
              onClick={() => evidence.mutate()}
              data-testid="incident-evidence-download"
            >
              {evidence.isPending ? 'Lager dokumentasjon …' : 'Last ned dokumentasjon'}
            </Button>
            <p className="mt-1 text-xs text-muted-foreground">
              Én PDF med avtale, betaling, tidslinje, chat og bilder. Last den opp i Stripe som
              bevis.
            </p>
          </div>
          {incident.disputeStatus !== 'lost' ? (
            <p className="text-sm text-muted-foreground" data-testid="chargeback-waiting">
              Venter på bankens avgjørelse. Pengene kan hentes eller saken lukkes først når
              chargebacken er tapt.
            </p>
          ) : (
            <>
              <label className="block text-sm">
                Begrunnelse (minst 8 tegn)
                <textarea
                  className="mt-1 w-full rounded-md border bg-background p-2 text-sm"
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <div className="flex flex-wrap items-end gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={run.isPending || !reasonOk}
                  onClick={() =>
                    confirmThen(
                      'Chargebacken er tapt og utføreren har ikke fått pengene. Lukke den (ordren kanselleres, kunden har fått pengene fra banken)?',
                      { action: 'close-lost-chargeback', reason: reason.trim() }
                    )
                  }
                >
                  Lukk tapt chargeback
                </Button>
                <label className="text-sm">
                  Beløp å hente (kr)
                  <input
                    className="ml-2 w-28 rounded-md border bg-background p-1 text-sm"
                    inputMode="decimal"
                    value={amountKr}
                    onChange={(e) => setAmountKr(e.target.value)}
                  />
                </label>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={run.isPending || !reasonOk || !(amountMinor > 0)}
                  onClick={() =>
                    confirmThen(`Hente ${kr(amountMinor)} tilbake fra utførerens Stripe-konto?`, {
                      action: 'reverse-chargeback-transfer',
                      reason: reason.trim(),
                      amountMinor,
                    })
                  }
                >
                  Hent tilbake fra utfører
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default function StripeIncidentsPage() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin-stripe-incidents'],
    queryFn: fetchStripeIncidents,
  });

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="Stripe-hendelser"
        description="Chargebacks, doble betalinger, ukjente betalinger og refusjoner som venter på en avgjørelse. En tvist på samme ordre kan først løses når chargebacken er avgjort her."
      />
      {isError ? (
        <ErrorState error={{ message: 'Kunne ikke hente Stripe-hendelser.' }} onRetry={refetch} />
      ) : (
        <Section title={`Venter på avgjørelse${data ? ` (${data.length})` : ''}`}>
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Henter …</p>
          ) : data && data.length > 0 ? (
            <div className="space-y-3">
              {data.map((incident) => (
                <IncidentCard key={incident._id} incident={incident} />
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Ingen hendelser venter.</p>
          )}
        </Section>
      )}
    </div>
  );
}
