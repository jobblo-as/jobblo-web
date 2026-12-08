/**
 * The renovation contract as a PDF, rendered from its stored terms and signatures.
 *
 * Jobblo's look: a green header band with the wordmark on the first page, a slim running
 * header on the others, numbered sections with green numbers, the parties side by side, the
 * price and dates as a tinted key-facts box, readable clauses kept together across pages,
 * signature boxes, and a footer with the contract ID and "Side x av y" on every page.
 *
 * ponytail: a hand-written PDF (A4, the standard Helvetica and Courier fonts, WinAnsi so
 * æ ø å print, PDF rectangles and lines for the design) instead of a PDF library; line widths
 * come from Helvetica's metrics for ASCII and a safe average for the rest. The wordmark is text,
 * not the logo image. Use a library (pdfkit) when it needs the logo, embedded fonts or tables.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { clausesOf, payableKr } = require('./contractClauses');

const PAGE = { width: 595, height: 842, margin: 56 };
const CONTENT_W = PAGE.width - 2 * PAGE.margin;
const FIRST_TOP = PAGE.height - 108; // below the logo header
const TOP = PAGE.height - 74; // below the running header
const BOTTOM = 70; // above the footer

// Jobblo's colours (the web's brand tokens) as PDF RGB.
const C = {
  brand: [0.18, 0.4, 0.255], // #2E6641
  ink: [0.043, 0.043, 0.043], // #0B0B0B
  muted: [0.388, 0.4, 0.373], // #63665F
  line: [0.85, 0.855, 0.83],
  tint: [0.918, 0.945, 0.914], // #EAF1E9
  white: [1, 1, 1],
  draftBg: [0.992, 0.945, 0.839],
  draftInk: [0.478, 0.294, 0.039],
  signBg: [0.894, 0.925, 0.973],
  signInk: [0.165, 0.298, 0.525],
};
const rgb = (c) => c.map((v) => v.toFixed(3)).join(' ');

// Helvetica advance widths (per 1000 em) for ASCII 32..126, from the standard AFM.
const ASCII_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const charWidth = (code) =>
  code >= 32 && code <= 126 ? ASCII_WIDTHS[code - 32] : code === 0xe6 || code === 0xc6 ? 950 : 620;

// Characters outside Latin-1 that WinAnsiEncoding still has, and spaces to plain space.
const WIN_ANSI = {
  '–': 0x96,
  '—': 0x97,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '€': 0x80,
  '…': 0x85,
};
const toWinAnsi = (text) =>
  Array.from(String(text ?? '').replace(/[ -​ ]/g, ' ')).map((ch) => {
    if (WIN_ANSI[ch]) return WIN_ANSI[ch];
    const code = ch.charCodeAt(0);
    return code < 256 ? code : 0x3f; // '?'
  });

const textWidth = (codes, size, bold) =>
  (codes.reduce((sum, c) => sum + charWidth(c), 0) * size * (bold ? 1.06 : 1)) / 1000;

/** A PDF string literal: ASCII as is, ( ) \ escaped, everything else as octal escapes. */
const pdfString = (codes) =>
  `(${codes
    .map((c) =>
      c === 0x28 || c === 0x29 || c === 0x5c
        ? `\\${String.fromCharCode(c)}`
        : c >= 32 && c < 127
          ? String.fromCharCode(c)
          : `\\${c.toString(8).padStart(3, '0')}`
    )
    .join('')})`;

/** Lines of at most `width` points, broken at spaces (a too-long word is cut). */
function wrap(text, size, bold, width) {
  const lines = [];
  for (const paragraph of String(text ?? '').split('\n')) {
    let line = [];
    for (const word of paragraph.split(' ')) {
      const candidate = line.length ? [...line, 0x20, ...toWinAnsi(word)] : toWinAnsi(word);
      if (textWidth(candidate, size, bold) <= width || !line.length) {
        line = candidate;
        while (textWidth(line, size, bold) > width) {
          let cut = line.length - 1;
          while (cut > 1 && textWidth(line.slice(0, cut), size, bold) > width) cut -= 1;
          lines.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      } else {
        lines.push(line);
        line = toWinAnsi(word);
      }
    }
    lines.push(line);
  }
  return lines;
}

// ── Drawing primitives (PDF content stream operators) ────────────────────────────────────────
const FONT = { regular: 'F1', bold: 'F2', mono: 'F3' };
const textOp = (x, y, codes, { size = 10, font = 'regular', color = C.ink } = {}) =>
  `BT /${FONT[font]} ${size} Tf ${rgb(color)} rg ${x.toFixed(1)} ${y.toFixed(1)} Td ${pdfString(codes)} Tj ET`;
const rectOp = (x, y, w, h, { fill, stroke, lineWidth = 0.6 } = {}) =>
  [
    'q',
    fill ? `${rgb(fill)} rg` : '',
    stroke ? `${rgb(stroke)} RG ${lineWidth} w` : '',
    `${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re`,
    fill && stroke ? 'B' : fill ? 'f' : 'S',
    'Q',
  ]
    .filter(Boolean)
    .join(' ');
const lineOp = (x1, y1, x2, y2, { color = C.line, width = 0.6 } = {}) =>
  `q ${rgb(color)} RG ${width} w ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S Q`;

const lineHeight = (size) => size * 1.42;

/**
 * Lays content out top to bottom over as many pages as it needs. `keep(height)` starts a new
 * page when a block that fits on one page does not fit in what is left of this one, so a
 * heading never ends a page and a clause is not split when it can be kept whole.
 */
function layout() {
  const pages = [[]];
  let y = FIRST_TOP;
  const draw = (op) => pages[pages.length - 1].push(op);
  const newPage = () => {
    pages.push([]);
    y = TOP;
  };
  const keep = (height) => {
    if (y - height < BOTTOM && height <= TOP - BOTTOM) newPage();
  };
  /** Wrapped text; a line that does not fit goes to the next page. */
  const text = (
    value,
    { size = 10, font = 'regular', color = C.ink, x = 0, width, gap = 4 } = {}
  ) => {
    const w = width ?? CONTENT_W - x;
    for (const codes of wrap(value, size, font === 'bold', w)) {
      if (y - lineHeight(size) < BOTTOM) newPage();
      y -= lineHeight(size);
      draw(textOp(PAGE.margin + x, y + size * 0.28, codes, { size, font, color }));
    }
    y -= gap;
  };
  const measure = (value, { size = 10, font = 'regular', x = 0, width, gap = 4 } = {}) =>
    wrap(value, size, font === 'bold', width ?? CONTENT_W - x).length * lineHeight(size) + gap;
  return {
    pages,
    draw,
    text,
    measure,
    keep,
    newPage,
    space: (h) => {
      y -= h;
    },
    get y() {
      return y;
    },
    set y(value) {
      y = value;
    },
  };
}

const kr = (value) => `${Number(value).toLocaleString('nb-NO').replace(/\s/g, ' ')} kr`;
const day = (value) =>
  value
    ? new Date(value).toLocaleDateString('nb-NO', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Europe/Oslo',
      })
    : '–';
const when = (value) =>
  new Date(value).toLocaleString('nb-NO', {
    timeZone: 'Europe/Oslo',
    dateStyle: 'long',
    timeStyle: 'short',
  });

/** The contract (a lean RenovationContract or toClient's shape) → PDF bytes. */
function renderContractPdf(contract, { forSigning = false } = {}) {
  const t = contract.terms;
  const L = layout();
  const GAP_SECTION = 14;

  /** A numbered section: green number, title, a thin rule; kept with `bodyHeight` of its body. */
  const section = (number, title, bodyHeight = 40) => {
    L.space(GAP_SECTION);
    L.keep(26 + Math.min(bodyHeight, 120));
    L.y -= lineHeight(12.5);
    const base = L.y + 12.5 * 0.28;
    const num = toWinAnsi(`${number}.`);
    L.draw(textOp(PAGE.margin, base, num, { size: 12.5, font: 'bold', color: C.brand }));
    const titleX = PAGE.margin + textWidth(num, 12.5, true) + 7;
    L.draw(textOp(titleX, base, toWinAnsi(title), { size: 12.5, font: 'bold', color: C.ink }));
    L.y -= 5;
    L.draw(lineOp(PAGE.margin, L.y, PAGE.margin + CONTENT_W, L.y));
    L.y -= 7;
  };

  /** Bullets with a hanging indent. */
  const bullets = (items, { size = 10, gap = 2 } = {}) => {
    for (const item of items) {
      const lines = wrap(item, size, false, CONTENT_W - 14);
      lines.forEach((codes, i) => {
        if (L.y - lineHeight(size) < BOTTOM) L.newPage();
        L.y -= lineHeight(size);
        if (i === 0)
          L.draw(textOp(PAGE.margin + 2, L.y + size * 0.28, [0x95], { size, color: C.brand }));
        L.draw(textOp(PAGE.margin + 14, L.y + size * 0.28, codes, { size }));
      });
      L.y -= gap;
    }
  };
  const bulletsHeight = (items, size = 10, gap = 2) =>
    items.reduce(
      (h, item) => h + wrap(item, size, false, CONTENT_W - 14).length * lineHeight(size) + gap,
      0
    );

  /** Side-by-side boxes (parties, signatures). Each cell draws itself in its column. */
  const columns = (cells, { fill = null, stroke = C.line, pad = 12 } = {}) => {
    const gutter = 14;
    const colW = (CONTENT_W - gutter) / cells.length;
    const heights = cells.map((cell) => cell.height(colW - 2 * pad) + 2 * pad);
    const height = Math.max(...heights);
    L.keep(height);
    const top = L.y;
    cells.forEach((cell, i) => {
      const x = PAGE.margin + i * (colW + gutter);
      L.draw(rectOp(x, top - height, colW, height, { fill, stroke }));
      L.y = top - pad;
      cell.draw(x + pad - PAGE.margin, colW - 2 * pad);
    });
    L.y = top - height;
  };

  /** Label / value rows in a tinted box (key facts). `full` rows span the whole width. */
  const factsBox = (rows) => {
    const pad = 12;
    const labelW = 150;
    const valueW = CONTENT_W - 2 * pad - labelW;
    const rowH = (row) =>
      row.full
        ? wrap(row.full, 10.5, true, CONTENT_W - 2 * pad).length * lineHeight(10.5) + 4
        : wrap(row.value, 10.5, !!row.strong, valueW).length * lineHeight(10.5) + 4;
    const height = rows.reduce((h, r) => h + rowH(r), 0) + 2 * pad - 4;
    L.keep(height);
    const top = L.y;
    L.draw(rectOp(PAGE.margin, top - height, CONTENT_W, height, { fill: C.tint }));
    L.y = top - pad;
    for (const row of rows) {
      if (row.full) {
        L.text(row.full, { size: 10.5, font: 'bold', color: C.brand, x: pad, gap: 4 });
        continue;
      }
      const rowTop = L.y;
      L.text(row.label, { size: 10.5, color: C.muted, x: pad, width: labelW - 8, gap: 0 });
      const afterLabel = L.y;
      L.y = rowTop;
      L.text(row.value, {
        size: 10.5,
        font: row.strong ? 'bold' : 'regular',
        x: pad + labelW,
        width: valueW,
        gap: 0,
      });
      L.y = Math.min(L.y, afterLabel) - 4;
    }
    L.y = top - height;
  };

  // ── Title and status ───────────────────────────────────────────────────────────────────────
  L.text('Avtale om oppussing', { size: 22, font: 'bold', gap: 2 });
  L.text(t.title, { size: 12.5, color: C.muted, gap: 8 });
  const status =
    contract.status === 'signed'
      ? { text: `Signert av begge parter ${when(contract.signedAt)}`, bg: C.tint, ink: C.brand }
      : forSigning
        ? {
            text: 'Til signering med BankID. Signaturene legges til av BankID.',
            bg: C.signBg,
            ink: C.signInk,
          }
        : { text: 'UTKAST – ikke signert av begge parter', bg: C.draftBg, ink: C.draftInk };
  {
    const codes = toWinAnsi(status.text);
    const w = textWidth(codes, 9, true) + 18;
    L.y -= 20;
    L.draw(rectOp(PAGE.margin, L.y, w, 19, { fill: status.bg }));
    L.draw(textOp(PAGE.margin + 9, L.y + 6.2, codes, { size: 9, font: 'bold', color: status.ink }));
  }

  // ── 1. Parties ─────────────────────────────────────────────────────────────────────────────
  const party = (label, name, details) => ({
    height: (w) =>
      lineHeight(8) +
      4 +
      wrap(name, 10.5, true, w).length * lineHeight(10.5) +
      details.reduce((h, d) => h + wrap(d, 9.5, false, w).length * lineHeight(9.5), 0),
    draw: (x, w) => {
      L.text(label.toUpperCase(), { size: 8, font: 'bold', color: C.brand, x, width: w, gap: 4 });
      L.text(name, { size: 10.5, font: 'bold', x, width: w, gap: 0 });
      for (const d of details) L.text(d, { size: 9.5, color: C.muted, x, width: w, gap: 0 });
    },
  });
  section(1, 'Parter', 90);
  columns([
    party('Oppdragsgiver', t.customer.name, [t.customer.email, t.customer.phone].filter(Boolean)),
    party(
      'Oppdragstaker',
      t.business.companyName ? `${t.business.companyName} (${t.business.name})` : t.business.name,
      [
        t.business.orgNumber && `Org.nr. ${t.business.orgNumber}`,
        t.business.email,
        t.business.phone,
      ].filter(Boolean)
    ),
  ]);

  // ── 2. Address ─────────────────────────────────────────────────────────────────────────────
  const address =
    [t.address.street, [t.address.postalCode, t.address.city].filter(Boolean).join(' ')]
      .filter(Boolean)
      .join(', ') || 'Ikke oppgitt';
  const home = t.work.home || {};
  const homeLine = [
    home.homeType,
    home.sizeM2 && `${home.sizeM2} m²`,
    home.rooms !== undefined && home.rooms !== null && `${home.rooms} rom`,
    home.bathrooms !== undefined && home.bathrooms !== null && `${home.bathrooms} bad`,
    home.yearBuilt && `bygget ${home.yearBuilt}`,
  ]
    .filter(Boolean)
    .join(' · ');
  section(2, 'Adresse', L.measure(address) + L.measure(homeLine, { size: 9 }));
  L.text(address, { gap: 1 });
  if (homeLine) L.text(homeLine, { size: 9, color: C.muted, gap: 0 });

  // ── 3. The work ────────────────────────────────────────────────────────────────────────────
  const areas = (t.work.areas || []).map(
    (a) =>
      `${a.label}: ${String(a.scope).toLowerCase()}, ${String(a.quality).toLowerCase()} kvalitet`
  );
  const includes = String(t.work.includes || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  section(3, 'Arbeidet', bulletsHeight(areas));
  bullets(areas);
  if (includes.length) {
    L.space(6);
    L.keep(lineHeight(10) + Math.min(bulletsHeight(includes), 80));
    L.text('Inkludert i prisen', { size: 10, font: 'bold', gap: 2 });
    if (includes.length === 1) L.text(includes[0]);
    else bullets(includes, { gap: 3 });
  }

  // ── 4. Price and payment, 5. Time ──────────────────────────────────────────────────────────
  const priceRows = [
    {
      label: 'Pris for hele arbeidet',
      value: `${kr(t.price)} ${t.vatIncluded === false ? 'eks.' : 'inkl.'} mva.`,
      strong: true,
    },
    ...(t.vatIncluded === false ? [{ full: `Totalt med 25 % mva: ${kr(payableKr(t))}` }] : []),
    {
      label: 'Betaling',
      value:
        t.paymentTerms === 'safepay'
          ? 'SafePay i Jobblo (beløpet holdes til arbeidet er godkjent)'
          : 'Direkte mellom partene',
    },
  ];
  section(4, 'Pris og betaling', 90);
  factsBox(priceRows);
  section(5, 'Tid', 60);
  factsBox([
    { label: 'Oppstart', value: day(t.startDate), strong: true },
    { label: 'Ferdig', value: day(t.endDate), strong: true },
  ]);

  // ── The clauses both parties signed (contractClauses.js), numbered after the five above ────
  let n = 6;
  for (const clause of clausesOf(t)) {
    const body = clause.paragraphs.reduce((h, p) => h + L.measure(p, { gap: 5 }), 0);
    section(n, clause.title, body);
    for (const paragraph of clause.paragraphs) L.text(paragraph, { gap: 5 });
    n += 1;
  }

  section(n, 'Om Jobblo', L.measure(t.notice));
  L.text(t.notice, { color: C.muted });

  // ── Signatures ─────────────────────────────────────────────────────────────────────────────
  const signatureCell = (role, label, partyName) => {
    const s = contract.signatures?.[role];
    const lines = s?.signedAt
      ? [
          s.method === 'bankid'
            ? `Signert med BankID ${when(s.signedAt)}`
            : `Signert i Jobblo ${when(s.signedAt)}`,
          s.method === 'bankid' && s.verifiedName ? `BankID-navn: ${s.verifiedName}` : null,
          s.method === 'bankid_verified' ? `BankID-verifisert identitet: ${s.verifiedName}` : null,
          s.earlyStartRequested
            ? 'Oppdragsgiver ba om at arbeidet starter før angrefristen er ute.'
            : null,
        ].filter(Boolean)
      : [];
    const name = s?.signedAt ? s.name : partyName;
    return {
      height: (w) =>
        lineHeight(8) +
        4 +
        wrap(name, 10.5, true, w).length * lineHeight(10.5) +
        (s?.signedAt
          ? lines.reduce((h, l) => h + wrap(l, 9, false, w).length * lineHeight(9), 4)
          : forSigning
            ? lineHeight(9) + 4
            : 62),
      draw: (x, w) => {
        L.text(label.toUpperCase(), { size: 8, font: 'bold', color: C.brand, x, width: w, gap: 4 });
        L.text(name, { size: 10.5, font: 'bold', x, width: w, gap: 4 });
        if (s?.signedAt) {
          lines.forEach((l, i) =>
            L.text(l, {
              size: 9,
              font: i === 0 ? 'bold' : 'regular',
              color: i === 0 ? C.brand : C.muted,
              x,
              width: w,
              gap: 0,
            })
          );
        } else if (forSigning) {
          L.text('Signeres med BankID', { size: 9, color: C.signInk, x, width: w, gap: 0 });
        } else {
          // Room to sign a printed copy.
          for (const caption of ['Signatur', 'Sted og dato']) {
            L.y -= 20;
            L.draw(lineOp(PAGE.margin + x, L.y, PAGE.margin + x + w, L.y, { color: C.muted }));
            L.text(caption, { size: 7.5, color: C.muted, x, width: w, gap: 0 });
          }
        }
      },
    };
  };
  section(n + 1, 'Signaturer', 120);
  columns([
    signatureCell('customer', 'Oppdragsgiver', t.customer.name),
    signatureCell(
      'business',
      'Oppdragstaker',
      t.business.companyName ? `${t.business.companyName} (${t.business.name})` : t.business.name
    ),
  ]);

  L.space(12);
  L.keep(30);
  L.text(`Avtale-ID: ${contract._id}`, { size: 8, color: C.muted, gap: 1 });
  if (contract.documentHash)
    L.text(`Dokument-hash (SHA-256): ${contract.documentHash}`, {
      size: 7.5,
      font: 'mono',
      color: C.muted,
      gap: 0,
    });

  return buildPdf(L.pages, { title: t.title, id: String(contract._id) });
}

/**
 * Jobblo's wordmark (backend/assets/jobblo-wordmark.png, the web's header logo) for the PDF:
 * the PNG decoded with Node's zlib only (8-bit RGBA or RGB, non-interlaced), split into colour
 * and alpha, each re-compressed for a FlateDecode image with a soft mask. Read once. null when
 * the file is missing or in another PNG format: the header then shows the name as text.
 */
let logoCache;
function loadLogo() {
  if (logoCache !== undefined) return logoCache;
  logoCache = null;
  try {
    const png = fs.readFileSync(path.join(__dirname, '../../assets/jobblo-wordmark.png'));
    if (png.readUInt32BE(0) !== 0x89504e47) return logoCache;
    let width = 0;
    let height = 0;
    let colorType = 0;
    const idat = [];
    for (let at = 8; at < png.length;) {
      const length = png.readUInt32BE(at);
      const type = png.toString('latin1', at + 4, at + 8);
      const data = png.subarray(at + 8, at + 8 + length);
      if (type === 'IHDR') {
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        colorType = data[9];
        if (data[8] !== 8 || data[12] !== 0 || ![2, 6].includes(colorType)) return logoCache;
      } else if (type === 'IDAT') idat.push(data);
      else if (type === 'IEND') break;
      at += 12 + length;
    }
    const bpp = colorType === 6 ? 4 : 3;
    const stride = width * bpp;
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const pixels = Buffer.alloc(stride * height);
    for (let row = 0; row < height; row += 1) {
      const filter = raw[row * (stride + 1)];
      const line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
      for (let i = 0; i < stride; i += 1) {
        const a = i >= bpp ? pixels[row * stride + i - bpp] : 0;
        const b = row ? pixels[(row - 1) * stride + i] : 0;
        const c = row && i >= bpp ? pixels[(row - 1) * stride + i - bpp] : 0;
        let value = line[i];
        if (filter === 1) value += a;
        else if (filter === 2) value += b;
        else if (filter === 3) value += (a + b) >> 1;
        else if (filter === 4) {
          const pa = Math.abs(b - c);
          const pb = Math.abs(a - c);
          const pc = Math.abs(a + b - 2 * c);
          value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        pixels[row * stride + i] = value & 0xff;
      }
    }
    const rgb = Buffer.alloc(width * height * 3);
    const alpha = Buffer.alloc(width * height);
    for (let i = 0; i < width * height; i += 1) {
      pixels.copy(rgb, i * 3, i * bpp, i * bpp + 3);
      alpha[i] = bpp === 4 ? pixels[i * bpp + 3] : 255;
    }
    logoCache = {
      width,
      height,
      rgb: zlib.deflateSync(rgb).toString('latin1'),
      alpha: zlib.deflateSync(alpha).toString('latin1'),
    };
  } catch (err) {
    console.error('[renovation] contract PDF logo not loaded:', err.message);
  }
  return logoCache;
}

/** Draws the logo `height` points tall with its lower-left corner at (x, y). */
const logoOp = (logo, x, y, height) =>
  `q ${((logo.width / logo.height) * height).toFixed(2)} 0 0 ${height} ${x} ${y} cm /Logo Do Q`;

/**
 * The header (logo and a green rule on the first page, a slim running header on the others) and
 * the footer with the contract ID and page numbers, around each page.
 */
function chrome(
  index,
  count,
  {
    title,
    id,
    logo,
    tag = 'Avtale inngått via Jobblo',
    header = 'Avtale om oppussing',
    footer = `Jobblo · Avtale om oppussing · Avtale-ID ${id}`,
  }
) {
  const ops = [];
  const right = (codes, size, bold) => PAGE.width - PAGE.margin - textWidth(codes, size, bold);
  if (index === 0) {
    ops.push(rectOp(0, PAGE.height - 6, PAGE.width, 6, { fill: C.brand }));
    if (logo) ops.push(logoOp(logo, PAGE.margin, PAGE.height - 66, 32));
    else
      ops.push(
        textOp(PAGE.margin, PAGE.height - 58, toWinAnsi('Jobblo'), {
          size: 24,
          font: 'bold',
          color: C.brand,
        })
      );
    const tagCodes = toWinAnsi(tag);
    ops.push(
      textOp(right(tagCodes, 9, false), PAGE.height - 56, tagCodes, { size: 9, color: C.muted })
    );
    ops.push(
      lineOp(PAGE.margin, PAGE.height - 80, PAGE.width - PAGE.margin, PAGE.height - 80, {
        color: C.brand,
        width: 1.4,
      })
    );
  } else {
    if (logo) ops.push(logoOp(logo, PAGE.margin, PAGE.height - 47, 16));
    else
      ops.push(
        textOp(PAGE.margin, PAGE.height - 42, toWinAnsi('Jobblo'), {
          size: 12,
          font: 'bold',
          color: C.brand,
        })
      );
    // The title, cut to the room right of the logo.
    const room = CONTENT_W - 70;
    let head = toWinAnsi(`${header} · ${title || ''}`);
    if (textWidth(head, 8, false) > room) {
      while (head.length && textWidth([...head, 0x85], 8, false) > room) head = head.slice(0, -1);
      head = [...head, 0x85];
    }
    ops.push(textOp(right(head, 8, false), PAGE.height - 41, head, { size: 8, color: C.muted }));
    ops.push(lineOp(PAGE.margin, PAGE.height - 54, PAGE.width - PAGE.margin, PAGE.height - 54));
  }
  ops.push(lineOp(PAGE.margin, 50, PAGE.width - PAGE.margin, 50));
  ops.push(
    textOp(PAGE.margin, 36, toWinAnsi(footer), {
      size: 7.5,
      color: C.muted,
    })
  );
  const pageNo = toWinAnsi(`Side ${index + 1} av ${count}`);
  ops.push(textOp(right(pageNo, 8, true), 36, pageNo, { size: 8, font: 'bold', color: C.muted }));
  return ops;
}

/** Draws image `index` of meta.images (see buildPdf) `w` x `h` points with its lower-left corner at (x, y). */
const imageOp = (index, x, y, w, h) =>
  `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(1)} ${y.toFixed(1)} cm /Im${index} Do Q`;

/**
 * The PDF file around the page content streams (and the logo image, when there is one).
 * meta: { title, id } for the chrome (plus its optional tag/header/footer texts), `docTitle`
 * for the file's title, and `images`: baseline JPEGs `{ jpeg: Buffer, width, height }` drawn
 * with imageOp(i, ...).
 */
function buildPdf(pages, meta) {
  const objects = [];
  const add = (body) => objects.push(body) && objects.length;
  const catalog = add(null);
  const pagesObj = add(null);
  const font = (name) =>
    add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`);
  const f1 = font('Helvetica');
  const f2 = font('Helvetica-Bold');
  const f3 = font('Courier');
  const logo = loadLogo();
  let xobjects = '';
  if (logo) {
    const image = (colorSpace, data, extra = '') =>
      add(
        `<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /${colorSpace} /BitsPerComponent 8 /Filter /FlateDecode${extra} /Length ${Buffer.byteLength(data, 'latin1')} >>\nstream\n${data}\nendstream`
      );
    const mask = image('DeviceGray', logo.alpha);
    xobjects = ` /Logo ${image('DeviceRGB', logo.rgb, ` /SMask ${mask} 0 R`)} 0 R`;
  }
  (meta.images || []).forEach((img, i) => {
    const data = img.jpeg.toString('latin1');
    xobjects += ` /Im${i} ${add(
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.jpeg.length} >>
stream
${data}
endstream`
    )} 0 R`;
  });
  if (xobjects) xobjects = ` /XObject <<${xobjects} >>`;
  const info = add(
    `<< /Title ${pdfString(toWinAnsi(meta.docTitle ?? `Avtale om oppussing – ${meta.title}`))} /Producer (Jobblo) >>`
  );
  const pageIds = [];
  pages.forEach((ops, index) => {
    const stream = [...chrome(index, pages.length, { ...meta, logo }), ...ops].join('\n');
    const content = add(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`
    );
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R >>${xobjects} >> /Contents ${content} 0 R >>`
      )
    );
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

module.exports = {
  renderContractPdf,
  wrap,
  toWinAnsi,
  // The drawing kit, shared with the chargeback evidence pack (services/safepay/chargebackEvidencePdf.js).
  PAGE,
  CONTENT_W,
  BOTTOM,
  C,
  layout,
  lineHeight,
  textWidth,
  textOp,
  rectOp,
  lineOp,
  imageOp,
  buildPdf,
  kr,
  day,
  when,
};
