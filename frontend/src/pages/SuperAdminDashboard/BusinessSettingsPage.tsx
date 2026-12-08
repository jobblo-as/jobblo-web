import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import {
  fetchAdminBusinessSettings,
  updateAdminBusinessSetting,
  type AdminBusinessSetting,
} from '../../api/admin';
import { AdminPageHeader } from '../../components/admin';
import { ErrorState, Section } from '../../components/developer/kit';
import { Input } from '../../components/developer/ui/input';
import { Button } from '../../components/developer/ui/button';
import { Switch } from '../../components/developer/ui/switch';

/**
 * Priser og grenser (subscriptions spec, section 8 Settings): the free-contact limit, the
 * SafePay fee and the «Haster» price and duration, and the payment switches (Vipps in SafePay,
 * the Vipps logo, the subscription VAT rate), with every change logged. The server checks the
 * bounds and formats; the form only mirrors them. Packages are edited on Planer.
 */

const when = (iso: string) =>
  new Date(iso).toLocaleString('nb-NO', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const show = (v: unknown) => (v === null || v === undefined ? '—' : String(v));

function useSaveSetting(setting: AdminBusinessSetting) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (value: number | boolean | string) =>
      updateAdminBusinessSetting(setting.key, value),
    onSuccess: () => {
      toast.success(`${setting.label} lagret`);
      void queryClient.invalidateQueries({ queryKey: ['admin-business-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['config', 'public'] });
    },
    onError: (error: { response?: { data?: { message?: string } } }) =>
      toast.error(error.response?.data?.message || 'Kunne ikke lagre'),
  });
}

const meta = (setting: AdminBusinessSetting) =>
  `${setting.isDefault ? 'bruker standard' : 'lagret'}${
    setting.updatedAt ? ` · endret ${when(setting.updatedAt)}` : ''
  }`;

/** An on/off switch: saved (and logged) the moment it is flipped. */
function SwitchRow({ setting }: { setting: AdminBusinessSetting }) {
  const save = useSaveSetting(setting);
  const id = `setting-${setting.key}`;
  return (
    <div className="flex items-start justify-between gap-4 border-b border-border py-4 last:border-0">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {setting.label}
        </label>
        <p className="text-xs text-muted-foreground">{setting.description}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {setting.value === true ? 'På' : 'Av'} · {meta(setting)}
        </p>
      </div>
      <Switch
        id={id}
        aria-label={setting.label}
        checked={setting.value === true}
        disabled={save.isPending}
        onCheckedChange={(on) => save.mutate(on)}
      />
    </div>
  );
}

/** A text value (a Stripe id): empty switches it off. */
function TextRow({ setting }: { setting: AdminBusinessSetting }) {
  const [draft, setDraft] = useState(String(setting.value ?? ''));
  const save = useSaveSetting(setting);
  const value = draft.trim();
  const invalid = value !== '' && !/^txr_[A-Za-z0-9]+$/.test(value);
  const changed = !invalid && value !== setting.value;
  const id = `setting-${setting.key}`;
  return (
    <div className="flex flex-col gap-3 border-b border-border py-4 last:border-0 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {setting.label}
        </label>
        <p className="text-xs text-muted-foreground">{setting.description}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {setting.value ? 'På' : 'Av (tom)'} · {meta(setting)}
        </p>
      </div>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed) save.mutate(value);
        }}
      >
        <Input
          id={id}
          value={draft}
          placeholder="txr_…"
          onChange={(e) => setDraft(e.target.value)}
          aria-invalid={invalid}
          className="w-56 font-mono text-xs"
        />
        <Button type="submit" size="sm" disabled={!changed || save.isPending}>
          {save.isPending ? 'Lagrer…' : 'Lagre'}
        </Button>
      </form>
    </div>
  );
}

function SettingRow({ setting }: { setting: AdminBusinessSetting }) {
  const [draft, setDraft] = useState(String(setting.value));
  const value = Number(draft.replace(',', '.'));
  const min = setting.min ?? 0;
  const max = setting.max ?? Infinity;
  const invalid =
    draft.trim() === '' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (setting.integer && !Number.isInteger(value));
  const changed = !invalid && value !== setting.value;
  const save = useSaveSetting(setting);

  const id = `setting-${setting.key}`;
  return (
    <div className="flex flex-col gap-3 border-b border-border py-4 last:border-0 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {setting.label}
        </label>
        <p className="text-xs text-muted-foreground">{setting.description}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Standard {setting.default} {setting.unit} · tillatt {setting.min}–{setting.max}{' '}
          {setting.unit}
          {setting.isDefault ? ' · bruker standard' : ''}
          {setting.updatedAt ? ` · endret ${when(setting.updatedAt)}` : ''}
        </p>
      </div>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed) save.mutate(value);
        }}
      >
        <Input
          id={id}
          inputMode="decimal"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-invalid={invalid}
          className="w-28 text-right tabular-nums"
        />
        <span className="w-8 text-sm text-muted-foreground">{setting.unit}</span>
        <Button type="submit" size="sm" disabled={!changed || save.isPending}>
          {save.isPending ? 'Lagrer…' : 'Lagre'}
        </Button>
      </form>
    </div>
  );
}

export default function BusinessSettingsPage() {
  const query = useQuery({
    queryKey: ['admin-business-settings'],
    queryFn: fetchAdminBusinessSettings,
  });

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="Priser og grenser"
        description="Gratis-grensen for private, SafePay-gebyret, prisen og varigheten for «Haster» og fremheving, og betalingsbryterne (Vipps, Vipps-logo, mva-sats). Endringer gjelder nye betalinger; betalte ordrer og kjøp beholder sine beløp. Alt logges."
      />

      {query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <Section title="Innstillinger">
          {query.isLoading ? (
            <p className="py-4 text-sm text-muted-foreground">Laster…</p>
          ) : (
            query.data?.settings.map((s) =>
              s.type === 'boolean' ? (
                <SwitchRow key={s.key} setting={s} />
              ) : s.type === 'text' ? (
                <TextRow key={`${s.key}:${s.value}`} setting={s} />
              ) : (
                <SettingRow key={`${s.key}:${s.value}`} setting={s} />
              )
            )
          )}
        </Section>
      )}

      <Section title="Endringslogg" description="Siste endringer i innstillinger og brytere.">
        {query.data && query.data.history.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">Ingen endringer ennå.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-2 font-medium">Tid</th>
                <th className="py-2 font-medium">Admin</th>
                <th className="py-2 font-medium">Innstilling</th>
                <th className="py-2 text-right font-medium">Fra → til</th>
              </tr>
            </thead>
            <tbody>
              {query.data?.history.map((h) => (
                <tr key={h.id} className="border-t border-border">
                  <td className="py-2 text-xs">{when(h.at)}</td>
                  <td className="py-2 text-xs">{h.admin?.name || h.admin?.email || '—'}</td>
                  <td className="py-2 font-mono text-xs">{h.key || h.description}</td>
                  <td className="py-2 text-right tabular-nums text-xs">
                    {show(h.from)} → {show(h.to)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </div>
  );
}
