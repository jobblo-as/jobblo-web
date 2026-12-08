/**
 * Reads one FINN housing listing for the renovation planner (renovation PDF section 1): the
 * listing's text, which the AI then reads like pasted text (aiController.renovationFacts).
 *
 * OFF unless FINN_FETCH_ENABLED=true. FINN's terms restrict automated collection and Jobblo is
 * asking FINN for permission first; until then the planner keeps its fallbacks (paste the text,
 * upload the prospectus or photos). When on, it fetches only the one listing a signed-in user
 * asks for, from a URL built here from the FINN code (never the user's URL), only on finn.no,
 * with a timeout and a size cap, and keeps each listing's text for a few hours so the same
 * listing is not fetched again.
 */

const FINN_HOST = 'www.finn.no';
const listingUrl = (code) => `https://${FINN_HOST}/realestate/homes/ad.html?finnkode=${code}`;
const TIMEOUT_MS = 8000;
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_TEXT = 7000; // the AI facts route reads at most 8 000 characters
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 200;

const enabled = (env = process.env) => env.FINN_FETCH_ENABLED === 'true';

class FinnError extends Error {
  constructor(status, error, code) {
    super(error);
    this.status = status;
    this.body = code ? { error, code } : { error };
  }
}

// ponytail: one process-local cache (lost on restart, not shared between instances). Enough to
// spare FINN repeated fetches of one listing; move it to Redis if several instances serve this.
const cache = new Map();
const cached = (code, now) => {
  const hit = cache.get(code);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.value;
  cache.delete(code);
  return null;
};
const remember = (code, value, now) => {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(code, { at: now, value });
};

const NAMED = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  aring: 'å',
  Aring: 'Å',
  oslash: 'ø',
  Oslash: 'Ø',
  aelig: 'æ',
  AElig: 'Æ',
  eacute: 'é',
  Eacute: 'É',
  egrave: 'è',
  aacute: 'á',
  oacute: 'ó',
  uuml: 'ü',
  Uuml: 'Ü',
  ouml: 'ö',
  Ouml: 'Ö',
  auml: 'ä',
  Auml: 'Ä',
  ccedil: 'ç',
  deg: '°',
  middot: '·',
  hellip: '…',
  euro: '€',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  sup2: '²',
  ndash: '–',
  mdash: '—',
  laquo: '«',
  raquo: '»',
};
const decode = (text) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d?);/gi, (whole, entity) => {
    if (entity[0] === '#') {
      const code =
        entity[1] === 'x' || entity[1] === 'X'
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : ' ';
    }
    return NAMED[entity] ?? whole;
  });

const meta = (html, name) => {
  const tag = html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*>`, 'i'))?.[0];
  const content = tag?.match(/content=["']([^"']*)["']/i)?.[1];
  return content ? decode(content).trim() : '';
};

/** The listing's readable text: title, description and the page's main text, without markup. */
function listingText(html) {
  const title = meta(html, 'og:title') || decode(html.match(/<title>([^<]*)/i)?.[1] || '').trim();
  const description = meta(html, 'og:description') || meta(html, 'description');
  const body = (html.match(/<main[\s\S]*?<\/main>/i) ||
    html.match(/<body[\s\S]*<\/body>/i) || [html])[0];
  const lines = decode(
    body
      .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/dt|\/dd|\/section)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 1);
  const seen = new Set();
  const unique = lines.filter((line) => !seen.has(line) && seen.add(line));
  const text = [title, description, ...unique].filter(Boolean).join('\n');
  return { title, text: text.slice(0, MAX_TEXT) };
}

/** The response body as text, refusing more than MAX_BYTES. */
async function readCapped(res) {
  const declared = Number(res.headers.get('content-length'));
  if (declared > MAX_BYTES) throw new FinnError(502, 'Annonsen er for stor til å leses.');
  if (!res.body?.getReader) return (await res.text()).slice(0, MAX_BYTES);
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new FinnError(502, 'Annonsen er for stor til å leses.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The listing with this FINN code → `{ finnCode, title, text }`. `code` must already be a
 * FINN code (routes/renovation.finnCodeOf). Throws FinnError for the client.
 */
async function fetchListing(code, { fetchImpl = fetch, now = Date.now(), env = process.env } = {}) {
  if (!enabled(env))
    throw new FinnError(
      404,
      'Henting fra FINN er ikke slått på. Lim inn teksten fra annonsen i stedet.',
      'FINN_FETCH_DISABLED'
    );
  if (!/^\d{6,12}$/.test(String(code || ''))) throw new FinnError(400, 'Ugyldig FINN-kode.');
  const hit = cached(code, now);
  if (hit) return hit;

  let url = listingUrl(code);
  let res;
  for (let hop = 0; ; hop += 1) {
    try {
      res = await fetchImpl(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'User-Agent': 'Jobblo-oppussingskalkulator/1.0', Accept: 'text/html' },
      });
    } catch {
      throw new FinnError(502, 'FINN svarte ikke. Prøv igjen, eller lim inn teksten selv.');
    }
    if (res.status < 300 || res.status >= 400) break;
    // Redirects are followed only within FINN, over https, a few times.
    const next = res.headers.get('location');
    let target;
    try {
      target = new URL(next, url);
    } catch {
      target = null;
    }
    if (
      !target ||
      target.protocol !== 'https:' ||
      target.hostname !== FINN_HOST ||
      hop >= MAX_REDIRECTS
    )
      throw new FinnError(502, 'Kunne ikke lese annonsen fra FINN.');
    url = target.toString();
  }
  if (res.status === 404 || res.status === 410)
    throw new FinnError(404, 'Fant ikke annonsen på FINN. Sjekk FINN-koden.');
  if (!res.ok)
    throw new FinnError(502, 'FINN svarte ikke. Prøv igjen, eller lim inn teksten selv.');
  if (!/text\/html/i.test(res.headers.get('content-type') || ''))
    throw new FinnError(502, 'Kunne ikke lese annonsen fra FINN.');

  const { title, text } = listingText(await readCapped(res));
  if (text.length < 40)
    throw new FinnError(502, 'Fant ingen tekst i annonsen. Lim inn teksten selv.');
  const value = { finnCode: code, title, text };
  remember(code, value, now);
  return value;
}

module.exports = { enabled, fetchListing, listingText, FinnError, listingUrl, _cache: cache };
