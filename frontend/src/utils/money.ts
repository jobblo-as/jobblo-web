/**
 * A money amount in kroner, read from its øre twin when the server sent one.
 *
 * The API sends every amount twice (backend middleware/minorTwins.js): kroner for app builds
 * already in the App Store (`agreedPrice: 500`) and øre as an integer (`agreedPriceMinor:
 * 50000`, subscriptions spec section 9). Reading the øre twin avoids float drift; the kroner
 * field is the fallback for an older server or a value the server did not twin.
 */
export function nok(source: unknown, key: string): number {
  if (!source || typeof source !== 'object') return 0;
  const record = source as Record<string, unknown>;
  const minor = record[`${key}Minor`];
  if (typeof minor === 'number' && Number.isSafeInteger(minor)) return minor / 100;
  const kroner = Number(record[key]);
  return Number.isFinite(kroner) ? kroner : 0;
}
