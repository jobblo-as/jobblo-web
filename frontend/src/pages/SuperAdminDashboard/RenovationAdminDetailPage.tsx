import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { ArrowLeft, Check, Download, Loader2 } from 'lucide-react';
import { AdminConfirmDialog } from '../../components/admin/AdminConfirmDialog';
import { AdminErrorState } from '../../components/admin/AdminErrorState';
import { AdminLoadingSkeleton } from '../../components/admin/AdminLoadingSkeleton';
import { StatusBadge } from '../../components/developer/kit';
import { Button } from '../../components/developer/ui/button';
import { Textarea } from '../../components/developer/ui/textarea';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { dateTime } from '@/lib/devFormat';
import { cn } from '@/lib/utils';
import {
  STAGE_LABELS,
  cancelAdminRenovationBankid,
  cancelAdminRenovationContract,
  downloadAdminContractPdf,
  fetchRenovationProject,
  type AdminRenovationDetail,
  type RenovationStage,
} from '../../api/admin/renovation';
import { StageBadge } from './RenovationAdminPage';

const kr = (v: number | null | undefined) =>
  v === null || v === undefined ? '–' : `${v.toLocaleString('nb-NO')} kr`;
const day = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString('nb-NO') : '–');
// The plan stores keys; the admin reads Norwegian.
const LABEL: Record<string, string> = {
  surface: 'overflate',
  full: 'total',
  budget: 'budsjett',
  standard: 'standard',
  good: 'god',
  premium: 'premium',
};
const label = (key: string) => LABEL[key] ?? key;
const capital = (text: string | null) => (text ? text[0].toUpperCase() + text.slice(1) : null);
const vat = (included?: boolean) => (included === false ? 'eks. mva.' : 'inkl. mva.');
const METHOD: Record<string, string> = {
  bankid: 'BankID (Idura Signatures)',
  bankid_verified: 'I appen, BankID-verifisert konto',
  in_app: 'I appen',
};
const CANCEL_REASON: Record<string, string> = {
  withdrawal: 'Angrerett',
  cancellation: 'Avbestilling',
  admin: 'Kansellert av admin',
};
// The two admin actions on a contract; each needs a reason (5..500 characters, as the server).
type AdminAction = 'contract' | 'bankid';
const ACTION: Record<AdminAction, { label: string; title: string; description: string }> = {
  contract: {
    label: 'Kanseller avtalen',
    title: 'Kanseller avtalen?',
    description:
      'Avtalen blir kansellert og prosjektet avsluttet. Kunden og bedriften får beskjed. Dette kan ikke angres.',
  },
  bankid: {
    label: 'Avbryt BankID-signering',
    title: 'Avbryt BankID-signeringen?',
    description:
      'Den åpne signeringsordren hos Idura stoppes. Partene må starte signeringen på nytt.',
  },
};
const noteOk = (note: string) => note.trim().length >= 5 && note.trim().length <= 500;
// The happy path, in order; "cancelled" is shown as a badge, not a step.
const FLOW: RenovationStage[] = [
  'posted',
  'offers',
  'accepted',
  'contract_signed',
  'payment',
  'in_progress',
  'completed',
];

function Card({
  title,
  children,
  testId,
}: {
  title: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section className="rounded-md border bg-card p-4" data-testid={testId}>
      <h2 className="mb-3 text-sm font-semibold text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 py-1 text-sm">
      <dt className="w-40 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </div>
  );
}

function Flow({ stage }: { stage: RenovationStage }) {
  const at = FLOW.indexOf(stage);
  return (
    <ol className="flex flex-wrap items-center gap-2" data-testid="renovation-admin-flow">
      {FLOW.map((step, i) => {
        const done = at >= 0 && i < at;
        const current = i === at;
        return (
          <li key={step} className="flex items-center gap-2">
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium',
                done && 'border-emerald-200 bg-emerald-50 text-emerald-700',
                current && 'border-primary bg-primary text-primary-foreground',
                !done && !current && 'text-muted-foreground'
              )}
              aria-current={current ? 'step' : undefined}
            >
              {done && <Check className="size-3" aria-hidden="true" />}
              {STAGE_LABELS[step]}
            </span>
            {i < FLOW.length - 1 && <span className="text-muted-foreground">→</span>}
          </li>
        );
      })}
      {stage === 'cancelled' && <StageBadge stage="cancelled" />}
    </ol>
  );
}

function Signature({
  label,
  s,
}: {
  label: string;
  s: NonNullable<AdminRenovationDetail['contract']>['signatures']['customer'];
}) {
  return (
    <div className="rounded-md bg-muted/40 p-3 text-sm">
      <p className="text-xs text-muted-foreground">{label}</p>
      {s?.signedAt ? (
        <dl className="mt-1 space-y-0.5 text-xs">
          <p className="text-sm font-medium text-foreground">{s.name}</p>
          <p>{dateTime(s.signedAt)}</p>
          <p>Metode: {METHOD[s.method] ?? s.method}</p>
          {s.verifiedName && <p>BankID-navn: {s.verifiedName}</p>}
          {s.earlyStartRequested && <p>Ba om oppstart før angrefristen</p>}
          {s.ip && <p className="text-muted-foreground">IP: {s.ip}</p>}
          {s.userAgent && (
            <p className="line-clamp-2 text-muted-foreground" title={s.userAgent}>
              Nettleser: {s.userAgent}
            </p>
          )}
        </dl>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">Ikke signert</p>
      )}
    </div>
  );
}

/**
 * Super admin: one renovation project end to end. Where it is in the flow, the home and plan,
 * every offer, the contract (terms, clauses, signatures with their audit, BankID order), the
 * SafePay order(s) and a timeline. The contract PDF can be downloaded; an admin can cancel the
 * contract or stop an open BankID signing, with a reason.
 */
export default function RenovationAdminDetailPage() {
  const { id = '' } = useParams();
  const [downloading, setDownloading] = useState(false);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin-renovation', 'project', id],
    queryFn: () => fetchRenovationProject(id),
    staleTime: 15_000,
  });
  const queryClient = useQueryClient();
  const [action, setAction] = useState<AdminAction | null>(null);
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const runAction = useMutation({
    mutationFn: ({ kind, note }: { kind: AdminAction; note: string }) =>
      kind === 'contract'
        ? cancelAdminRenovationContract(id, note)
        : cancelAdminRenovationBankid(id, note),
    onSuccess: (res, { kind }) => {
      toast.success(
        res.message ||
          (kind === 'contract' ? 'Avtalen er kansellert.' : 'BankID-signeringen er avbrutt.')
      );
      setAction(null);
      setNote('');
      void queryClient.invalidateQueries({ queryKey: ['admin-renovation'] });
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Kunne ikke utføre handlingen.')),
  });

  if (isLoading) return <AdminLoadingSkeleton rows={8} />;
  if (isError || !data) return <AdminErrorState onRetry={() => void refetch()} />;
  const { project, offers, contract, orders, events } = data;
  // As the server (renovation/contract.js cancelContract): not under an order that holds the
  // project (accepted ... completed) and not while BankID is closing; it used to be offered
  // on every signed contract and fail with 409.
  const HOLDING_ORDER = [
    'awaiting_payment',
    'accepted',
    'paid',
    'in_progress',
    'ready_for_review',
    'disputed',
    'completed',
  ];
  const canCancelContract =
    (contract?.status === 'draft' || contract?.status === 'signed') &&
    contract?.bankid?.status !== 'closing' &&
    !orders.some((o) => HOLDING_ORDER.includes(o.status));
  const canCancelBankid = ['creating', 'open'].includes(contract?.bankid?.status ?? '');

  const download = async () => {
    setDownloading(true);
    try {
      await downloadAdminContractPdf(project._id);
    } catch {
      toast.error('Kunne ikke laste ned avtalen.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="space-y-4">
      <Link
        to="/dashboard/renovation"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> Oppussing
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{project.title}</h1>
          <p className="text-sm text-muted-foreground">
            Lagt ut {dateTime(project.createdAt)} · Oppdrag-status:{' '}
            <StatusBadge status={project.status} />
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" asChild>
            <Link to={`/dashboard/services/${project._id}`}>Se oppdraget</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to={`/oppussing/${project._id}/avtale`}>Avtalesiden</Link>
          </Button>
        </div>
      </div>

      <Card title="Flyt">
        <Flow stage={data.stage} />
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Kunde og bolig">
          <dl>
            <Row label="Kunde">
              {project.owner ? (
                <Link to={`/dashboard/users/${project.owner._id}`} className="hover:underline">
                  {project.owner.name}
                </Link>
              ) : (
                'Slettet bruker'
              )}{' '}
              <span className="text-muted-foreground">
                {project.owner?.email} {project.owner?.phone && `· ${project.owner.phone}`}
              </span>
            </Row>
            <Row label="Adresse">
              {[project.address.street, `${project.address.postalCode} ${project.address.city}`]
                .map((x) => x.trim())
                .filter(Boolean)
                .join(', ') || '–'}
            </Row>
            <Row label="Bolig">
              {[
                capital(project.homeType),
                `${project.plan.facts.sizeM2} m²`,
                `${project.plan.facts.rooms} rom`,
                `${project.plan.facts.bathrooms} bad`,
                project.yearBuilt && `bygget ${project.yearBuilt}`,
              ]
                .filter(Boolean)
                .join(', ')}
            </Row>
            <Row label="Budsjett">{kr(project.plan.budget)}</Row>
            <Row label="Jobblos anslag">
              {project.estimate ? `${kr(project.estimate.low)}–${kr(project.estimate.high)}` : '–'}
            </Row>
          </dl>
        </Card>
        <Card title="Plan">
          <ul className="space-y-1 text-sm">
            {(project.estimate?.areas ?? []).map((a) => (
              <li key={a.label} className="flex justify-between gap-3">
                <span>
                  {a.label} · {label(a.scope)} · {label(a.quality)}
                </span>
                <span className="text-muted-foreground">
                  {kr(a.low)}–{kr(a.high)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card title={`Tilbud (${offers.length})`} testId="renovation-admin-offers">
        {offers.length === 0 ? (
          <p className="text-sm text-muted-foreground">Ingen tilbud ennå.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1.5 pr-3">Bedrift</th>
                  <th className="pr-3">Pris</th>
                  <th className="pr-3">Oppstart / varighet</th>
                  <th className="pr-3">Gjelder til</th>
                  <th className="pr-3">Status</th>
                  <th>Sendt</th>
                </tr>
              </thead>
              <tbody>
                {offers.map((o) => (
                  <tr key={o._id} className={cn('border-t', o.accepted && 'bg-emerald-50/60')}>
                    <td className="py-2 pr-3">
                      {o.business?._id ? (
                        <Link to={`/dashboard/users/${o.business._id}`} className="hover:underline">
                          {o.business.companyName || o.business.name}
                        </Link>
                      ) : (
                        'Slettet bruker'
                      )}
                      <p className="line-clamp-1 max-w-[260px] text-xs text-muted-foreground">
                        {o.offer.includes}
                      </p>
                    </td>
                    <td className="whitespace-nowrap pr-3">
                      {kr(o.offer.price)}{' '}
                      <span className="text-xs">{vat(o.offer.vatIncluded)}</span>
                    </td>
                    <td className="whitespace-nowrap pr-3 text-xs">
                      {day(o.offer.startDate)} · {o.offer.durationDays} d
                    </td>
                    <td className="whitespace-nowrap pr-3 text-xs">
                      {day(o.offer.validUntil)} {o.expired && '(utløpt)'}
                    </td>
                    <td className="pr-3">
                      <StatusBadge status={o.accepted ? 'accepted' : o.status} />
                    </td>
                    <td className="whitespace-nowrap text-xs text-muted-foreground">
                      {dateTime(o.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Avtale" testId="renovation-admin-contract">
        {!contract ? (
          <p className="text-sm text-muted-foreground">
            Ingen avtale ennå (ingen tilbud er godtatt).
          </p>
        ) : (
          <div className="space-y-4">
            <dl>
              <Row label="Status">
                <StatusBadge
                  status={contract.status}
                  label={
                    contract.status === 'signed'
                      ? 'Signert av begge'
                      : contract.status === 'cancelled'
                        ? 'Kansellert'
                        : 'Utkast'
                  }
                  tone={
                    contract.status === 'signed'
                      ? 'success'
                      : contract.status === 'cancelled'
                        ? 'danger'
                        : 'warning'
                  }
                />{' '}
                <span className="text-xs text-muted-foreground">versjon {contract.version}</span>
              </Row>
              <Row label="Pris">
                {kr(contract.terms.price)} {vat(contract.terms.vatIncluded)} ·{' '}
                {contract.terms.paymentTerms === 'direct' ? 'Direkte betaling' : 'SafePay'}
              </Row>
              <Row label="Tid">
                {day(contract.terms.startDate)} – {day(contract.terms.endDate)}
              </Row>
              <Row label="Laget / signert">
                {dateTime(contract.createdAt)} /{' '}
                {contract.signedAt ? dateTime(contract.signedAt) : '–'}
              </Row>
              {contract.cancellation && (
                <Row label="Kansellert">
                  <span data-testid="renovation-admin-cancellation">
                    {dateTime(contract.cancellation.at)} ·{' '}
                    {contract.cancellation.by === 'admin' ? 'admin' : 'kunden'} ·{' '}
                    {CANCEL_REASON[contract.cancellation.reason] ?? contract.cancellation.reason}
                    {contract.cancellation.note && (
                      <span className="block text-xs text-muted-foreground">
                        {contract.cancellation.note}
                      </span>
                    )}
                  </span>
                </Row>
              )}
              {contract.documentHash && (
                <Row label="Dokument-hash">
                  <span className="font-mono text-xs">{contract.documentHash}</span>
                </Row>
              )}
              <Row label="BankID">
                {contract.bankid ? (
                  <span className="text-xs">
                    <StatusBadge status={contract.bankid.status} /> ordre{' '}
                    <span className="font-mono">{contract.bankid.orderId ?? '–'}</span>
                    {contract.bankid.startedAt &&
                      ` · startet ${dateTime(contract.bankid.startedAt)}`}
                    {contract.bankid.signedPdfSha256 && (
                      <span className="block font-mono text-muted-foreground">
                        Signert PDF SHA-256: {contract.bankid.signedPdfSha256}
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">Ikke brukt</span>
                )}
              </Row>
            </dl>
            <div className="grid gap-3 sm:grid-cols-2">
              <Signature label="Oppdragsgiver" s={contract.signatures.customer} />
              <Signature label="Oppdragstaker" s={contract.signatures.business} />
            </div>
            <details className="rounded-md border p-3 text-sm">
              <summary className="cursor-pointer font-medium">
                Vilkår ({contract.terms.clauses.length})
              </summary>
              <div className="mt-2 space-y-2">
                {contract.terms.clauses.map((c) => (
                  <div key={c.key}>
                    <p className="font-medium">{c.title}</p>
                    {c.paragraphs.map((p) => (
                      <p key={p} className="text-muted-foreground">
                        {p}
                      </p>
                    ))}
                  </div>
                ))}
              </div>
            </details>
            <Button size="sm" variant="outline" onClick={download} disabled={downloading}>
              {downloading ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <Download aria-hidden="true" />
              )}
              Last ned avtalen (PDF)
            </Button>
            {(canCancelContract || canCancelBankid) && (
              <div className="space-y-3 border-t pt-4" data-testid="renovation-admin-actions">
                <div className="flex flex-wrap gap-2">
                  {canCancelContract && (
                    <Button
                      size="sm"
                      variant={action === 'contract' ? 'secondary' : 'outline'}
                      onClick={() => setAction('contract')}
                    >
                      {ACTION.contract.label}
                    </Button>
                  )}
                  {canCancelBankid && (
                    <Button
                      size="sm"
                      variant={action === 'bankid' ? 'secondary' : 'outline'}
                      onClick={() => setAction('bankid')}
                    >
                      {ACTION.bankid.label}
                    </Button>
                  )}
                </div>
                {action && (
                  <div className="space-y-2">
                    <label className="block text-sm font-medium" htmlFor="renovation-admin-note">
                      Begrunnelse (5–500 tegn)
                    </label>
                    <Textarea
                      id="renovation-admin-note"
                      rows={3}
                      maxLength={500}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={!noteOk(note) || runAction.isPending}
                        onClick={() => setConfirming(true)}
                        data-testid="renovation-admin-action-submit"
                      >
                        {runAction.isPending && <Loader2 className="animate-spin" />}
                        {ACTION[action].label}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setAction(null);
                          setNote('');
                        }}
                      >
                        Avbryt
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Card>
      {action && (
        <AdminConfirmDialog
          title={ACTION[action].title}
          description={ACTION[action].description}
          confirmText={ACTION[action].label}
          cancelText="Tilbake"
          variant="destructive"
          isOpen={confirming}
          onOpenChange={setConfirming}
          onConfirm={async () => {
            await runAction.mutateAsync({ kind: action, note: note.trim() });
          }}
        />
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="SafePay" testId="renovation-admin-orders">
          {orders.length === 0 ? (
            <p className="text-sm text-muted-foreground">Ingen ordre ennå.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {orders.map((o) => (
                <li key={o._id} className="flex items-center justify-between gap-3">
                  <Link to={`/dashboard/orders/${o._id}`} className="hover:underline">
                    <StatusBadge status={o.status} /> {kr(o.agreedPrice)}
                  </Link>
                  <span className="text-xs text-muted-foreground">{dateTime(o.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Tidslinje" testId="renovation-admin-timeline">
          <ol className="space-y-1.5 text-sm">
            {events.map((e, i) => (
              <li key={`${e.kind}-${i}`} className="flex gap-3">
                <span className="w-36 shrink-0 text-xs text-muted-foreground">
                  {dateTime(e.at)}
                </span>
                <span>{e.text}</span>
              </li>
            ))}
          </ol>
        </Card>
      </div>
    </div>
  );
}
