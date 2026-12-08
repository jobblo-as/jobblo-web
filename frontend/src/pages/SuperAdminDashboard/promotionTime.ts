/** Shared by the admin «Promotering» views (Haster and Fremheving): dates, money, time left. */

export const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('nb-NO', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

export const kr = (n: number) => `${n.toLocaleString('nb-NO')} kr`;

/** "2 t 15 min igjen" / "4 d igjen". */
export function timeLeft(iso: string | null, now: number) {
  if (!iso) return null;
  const minutes = Math.max(0, Math.round((new Date(iso).getTime() - now) / 60000));
  if (minutes >= 48 * 60) return `${Math.floor(minutes / 1440)} d igjen`;
  if (minutes >= 60)
    return `${Math.floor(minutes / 60)} t${minutes % 60 ? ` ${minutes % 60} min` : ''} igjen`;
  return `${minutes} min igjen`;
}

export const duration = (minutes: number) =>
  minutes % 1440 === 0
    ? `${minutes / 1440} døgn`
    : minutes % 60 === 0
      ? `${minutes / 60} timer`
      : `${minutes} minutter`;
