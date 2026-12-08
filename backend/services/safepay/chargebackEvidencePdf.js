/**
 * The chargeback documentation pack: everything Jobblo knows about one SafePay order in a
 * single PDF an admin downloads and uploads to Stripe as dispute evidence.
 *
 *   1. Avtalen       the job, the agreed price and fee, both parties
 *   2. Betalingen    when and how much was paid, Stripe references, the payout
 *   3. Tidslinje     the order history (payment, start, done, approval or 48h auto-release,
 *                    disputes and their outcome), and the review
 *   4. Chatten       the full conversation with timestamps
 *   5. Bilder        before/after, order attachments, review, chat and dispute photos
 *
 * It never contains bank numbers, phone numbers, tokens or secrets, and nothing is sent to
 * Stripe automatically. Photos are read only from our own Azure storage (downloadOwnBlob),
 * never from an arbitrary URL.
 *
 * ponytail: photos are re-encoded with sharp to JPEG (max 1000 px, 24 photos) and embedded in
 * the hand-written PDF of services/renovation/contractPdf.js; more photos are listed by name.
 */

const sharp = require('sharp');
const Order = require('../../models/Order');
const Payment = require('../../models/Payment');
const Payout = require('../../models/Payout');
const Service = require('../../models/Service');
const User = require('../../models/User');
const Chat = require('../../models/ChatMessage');
const Message = require('../../models/Message');
const Review = require('../../models/Review');
const Dispute = require('../../models/Dispute');
const StripePaymentIncident = require('../../models/StripePaymentIncident');
const { downloadOwnBlob } = require('../../utils/azureUpload');
const {
  PAGE,
  CONTENT_W,
  C,
  layout,
  lineHeight,
  textWidth,
  toWinAnsi,
  textOp,
  lineOp,
  rectOp,
  imageOp,
  buildPdf,
  kr,
  when,
} = require('../renovation/contractPdf');

const MAX_PHOTOS = 24;
const MAX_MESSAGES = 2000;
const MAX_TEXT = 2000;

const HISTORY_LABELS = {
  contract_created: 'Avtale opprettet',
  payment_confirmed: 'Betaling bekreftet',
  job_started: 'Arbeidet startet',
  started: 'Arbeidet startet',
  ready_for_review: 'Utføreren meldte arbeidet ferdig',
  work_approved: 'Kunden godkjente arbeidet',
  auto_released: 'Godkjent automatisk (kunden svarte ikke innen fristen)',
  dispute_opened: 'Tvist åpnet',
  safepay_dispute_opened: 'Tvist åpnet',
  dispute_reopened: 'Tvist gjenåpnet',
  dispute_resolved: 'Tvist avgjort',
  evidence_uploaded: 'Bilder lastet opp',
  evidence_added: 'Bilder lastet opp',
  evidence_removed: 'Bilde fjernet',
  admin_cancelled: 'Kansellert av Jobblo',
  auto_cancelled: 'Kansellert automatisk',
  canceled: 'Kansellert',
  direct_cancelled: 'Kansellert',
  direct_completed: 'Fullført',
  order_updated: 'Ordre oppdatert',
  provider_connect_timeout_refund_started: 'Refusjon startet (utføreren ble ikke klar i tide)',
  provider_connect_timeout_refunded: 'Refundert (utføreren ble ikke klar i tide)',
  late_payment_reconciliation_required: 'Sen betaling, sendt til avstemming',
  stripe_chargeback_lost: 'Bankreklamasjon tapt',
};

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|avif|tiff?)(\?|$)/i;
const clip = (value, max = MAX_TEXT) => {
  const text = String(value ?? '').trim();
  return text.length > max ? `${text.slice(0, max)} …` : text;
};
const fileName = (url) => {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() || url);
  } catch {
    return String(url);
  }
};
const minorKr = (minor) => (Number.isFinite(minor) ? kr(minor / 100) : '–');
const at = (value) => (value ? when(value) : '–');

/** Loads every record of the pack. null when the incident is not a chargeback with an order. */
async function collectChargebackEvidence(incidentId) {
  const incident = await StripePaymentIncident.findById(incidentId).lean();
  if (!incident || incident.kind !== 'charge_dispute' || !incident.orderId) return null;
  const order = await Order.findById(incident.orderId).lean();
  if (!order) return null;

  const [service, customer, provider, payment, payout, chat, legacyMessages, reviews, disputes] =
    await Promise.all([
      Service.findById(order.serviceId).select('title description').lean(),
      User.findById(order.customerId).select('name email').lean(),
      order.providerId
        ? User.findById(order.providerId).select('name email companyName orgNumber').lean()
        : null,
      Payment.findOne({ orderId: order._id }).lean(),
      Payout.findOne({ orderId: order._id }).lean(),
      order.chatId
        ? Chat.findById(order.chatId).lean()
        : Chat.findOne({ orderId: order._id }).lean(),
      Message.find({ orderId: order._id }).sort({ createdAt: 1 }).limit(MAX_MESSAGES).lean(),
      Review.find({ orderId: order._id }).lean(),
      Dispute.find({ orderId: order._id }).sort({ createdAt: 1 }).lean(),
    ]);

  const roleOf = (userId) =>
    !userId
      ? 'System'
      : String(userId) === String(order.customerId)
        ? 'Kunde'
        : String(userId) === String(order.providerId)
          ? 'Utfører'
          : 'Jobblo';

  const messages = [
    ...(chat?.messages || []).map((m) => ({
      at: m.createdAt,
      who: String(m.type || '').startsWith('system_') ? 'System' : roleOf(m.senderId),
      text: m.text,
      attachments: m.attachments || [],
    })),
    ...legacyMessages.map((m) => ({
      at: m.createdAt,
      who: roleOf(m.senderId),
      text: m.message,
      attachments: [...(m.images || []), ...(m.attachments || []).map((a) => a?.url)].filter(
        Boolean
      ),
    })),
  ]
    .filter((m) => m.at)
    .sort((a, b) => new Date(a.at) - new Date(b.at))
    .slice(0, MAX_MESSAGES);

  const timeline = [
    { at: order.createdAt, text: 'Ordre opprettet' },
    ...(order.history || [])
      .filter((h) => h.timestamp && h.action)
      .map((h) => {
        const note = [h.data?.reason, h.data?.note].find((v) => typeof v === 'string' && v.trim());
        return {
          at: h.timestamp,
          text: `${HISTORY_LABELS[h.action] || h.action} (${roleOf(h.userId)})${note ? `: ${clip(note, 300)}` : ''}`,
        };
      }),
  ];
  // Key moments that older orders may not have in their history.
  const has = (action) => (order.history || []).some((h) => h.action === action);
  if (order.paymentConfirmedAt && !has('payment_confirmed'))
    timeline.push({ at: order.paymentConfirmedAt, text: 'Betaling bekreftet' });
  if (order.startedAt && !has('job_started') && !has('started'))
    timeline.push({ at: order.startedAt, text: 'Arbeidet startet' });
  if (order.readyForReviewAt && !has('ready_for_review'))
    timeline.push({ at: order.readyForReviewAt, text: 'Utføreren meldte arbeidet ferdig' });
  if (order.completedAt && !has('work_approved') && !has('auto_released'))
    timeline.push({ at: order.completedAt, text: 'Arbeidet fullført' });
  if (payout?.transferCompletedAt)
    timeline.push({ at: payout.transferCompletedAt, text: 'Utbetalt til utføreren' });
  timeline.sort((a, b) => new Date(a.at) - new Date(b.at));

  const photos = [];
  const seen = new Set();
  const addPhoto = (url, label, date) => {
    if (typeof url !== 'string' || !url || seen.has(url)) return;
    seen.add(url);
    photos.push({ url, label, at: date });
  };
  (order.beforeImages || []).forEach((u) => addPhoto(u, 'Før arbeidet'));
  (order.afterImages || []).forEach((u) => addPhoto(u, 'Etter arbeidet'));
  (order.attachments || []).forEach((u) => addPhoto(u, 'Vedlegg til ordren'));
  reviews.forEach((r) =>
    (r.photos || []).forEach((u) => addPhoto(u, 'Bilde i anmeldelse', r.createdAt))
  );
  messages.forEach((m) =>
    m.attachments
      .filter((u) => IMAGE_EXT.test(String(u)))
      .forEach((u) => addPhoto(u, `Bilde i chatten (${m.who})`, m.at))
  );
  disputes.forEach((d) =>
    (d.evidence || [])
      .filter((ev) => String(ev.fileType || '').startsWith('image') || IMAGE_EXT.test(ev.fileUrl))
      .forEach((ev) => addPhoto(ev.fileUrl, 'Bevis i tvisten', ev.uploadedAt || ev.createdAt))
  );

  return {
    generatedAt: new Date(),
    incident,
    order,
    service,
    customer,
    provider,
    payment,
    payout,
    messages,
    timeline,
    reviews,
    disputes,
    photos,
  };
}

/** One photo → { jpeg, width, height } for the PDF, or null when it cannot be read. */
async function loadPhoto(url) {
  try {
    const buffer = await downloadOwnBlob(url);
    if (!buffer) return null;
    const { data, info } = await sharp(buffer, { failOn: 'none', limitInputPixels: 50e6 })
      .rotate()
      .resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .jpeg({ quality: 70 })
      .toBuffer({ resolveWithObject: true });
    return info.channels === 3 ? { jpeg: data, width: info.width, height: info.height } : null;
  } catch {
    return null;
  }
}

/** The pack's records (collectChargebackEvidence, photos with `image` loaded) → PDF bytes. */
function renderChargebackEvidencePdf(e) {
  const { incident, order, service, customer, provider, payment, payout } = e;
  const L = layout();
  const images = [];

  const section = (number, title) => {
    L.space(14);
    L.keep(60);
    L.y -= lineHeight(12.5);
    const base = L.y + 12.5 * 0.28;
    const num = toWinAnsi(`${number}.`);
    L.draw(textOp(PAGE.margin, base, num, { size: 12.5, font: 'bold', color: C.brand }));
    L.draw(
      textOp(PAGE.margin + textWidth(num, 12.5, true) + 7, base, toWinAnsi(title), {
        size: 12.5,
        font: 'bold',
      })
    );
    L.y -= 5;
    L.draw(lineOp(PAGE.margin, L.y, PAGE.margin + CONTENT_W, L.y));
    L.y -= 7;
  };
  /** Label / value rows; the value wraps in its own column. */
  const rows = (items) => {
    const labelW = 150;
    for (const [label, value] of items) {
      if (value === undefined || value === null || value === '') continue;
      L.keep(lineHeight(10) * 2);
      const top = L.y;
      L.text(label, { size: 9.5, color: C.muted, width: labelW - 8, gap: 0 });
      const afterLabel = L.y;
      L.y = top;
      L.text(String(value), { size: 9.5, x: labelW, gap: 0 });
      L.y = Math.min(L.y, afterLabel) - 3;
    }
  };
  const sub = (title) => {
    L.space(6);
    L.keep(40);
    L.text(title, { size: 10, font: 'bold', gap: 2 });
  };

  // ── Title ──────────────────────────────────────────────────────────────────────────────────
  L.text('Dokumentasjon for bankreklamasjon', { size: 20, font: 'bold', gap: 2 });
  L.text(service?.title || order.checkoutProductName || 'Oppdrag', {
    size: 12.5,
    color: C.muted,
    gap: 8,
  });
  {
    const codes = toWinAnsi(
      `Generert ${at(e.generatedAt)} · Ordre ${order._id}${incident.livemode ? '' : ' · TESTMODUS'}`
    );
    L.y -= 20;
    L.draw(rectOp(PAGE.margin, L.y, textWidth(codes, 9, true) + 18, 19, { fill: C.tint }));
    L.draw(textOp(PAGE.margin + 9, L.y + 6.2, codes, { size: 9, font: 'bold', color: C.brand }));
  }
  L.space(10);
  rows([
    ['Stripe-reklamasjon', incident.stripeDisputeId],
    ['Status i Stripe', incident.disputeStatus],
    ['Årsak oppgitt av banken', incident.disputeReason],
    ['Omstridt beløp', minorKr(incident.amount)],
    ['Frist for dokumentasjon', incident.evidenceDueAt && at(incident.evidenceDueAt)],
  ]);

  // ── 1. The agreement ───────────────────────────────────────────────────────────────────────
  section(1, 'Avtalen');
  const price = order.agreedPrice ?? order.price;
  const feeMinor =
    Number.isFinite(order.checkoutAmountMinor) && Number.isFinite(price)
      ? order.checkoutAmountMinor - Math.round(price * 100)
      : null;
  rows([
    ['Oppdrag', service?.title || order.checkoutProductName],
    ['Avtalt pris', Number.isFinite(price) ? kr(price) : '–'],
    ['SafePay-gebyr', feeMinor !== null && feeMinor >= 0 ? minorKr(feeMinor) : null],
    ['Totalt betalt av kunden', minorKr(order.checkoutAmountMinor)],
    ['Kunde', [customer?.name, customer?.email].filter(Boolean).join(', ') || '–'],
    [
      'Utfører',
      [
        provider?.companyName ? `${provider.companyName} (${provider.name})` : provider?.name,
        provider?.orgNumber && `org.nr. ${provider.orgNumber}`,
        provider?.email,
      ]
        .filter(Boolean)
        .join(', ') || '–',
    ],
    ['Ordre opprettet', at(order.createdAt)],
    ['Avtalt dato', order.scheduledDate && at(order.scheduledDate)],
  ]);
  if (service?.description) {
    sub('Beskrivelse av oppdraget');
    L.text(clip(service.description, 4000), { size: 9.5, gap: 2 });
  }

  // ── 2. Payment ─────────────────────────────────────────────────────────────────────────────
  section(2, 'Betalingen');
  rows([
    ['Betalt', at(order.paymentConfirmedAt || payment?.createdAt)],
    ['Beløp', minorKr(order.checkoutAmountMinor ?? payment?.amountMinor)],
    ['Valuta', String(order.checkoutCurrency || 'nok').toUpperCase()],
    [
      'Betalingsmåte',
      'SafePay (kort via Stripe Checkout, beløpet holdes til arbeidet er godkjent)',
    ],
    ['Stripe PaymentIntent', order.paymentIntentId || payment?.stripePaymentIntentId],
    ['Stripe Checkout-økt', order.checkoutSessionId || payment?.stripeSessionId],
    ['Stripe Charge', incident.chargeId],
    ['Betalingsstatus', [order.paymentStatus, payment?.status].filter(Boolean).join(' / ')],
    [
      'Utbetaling til utfører',
      payout
        ? `${payout.status}${payout.transferCompletedAt ? `, ${at(payout.transferCompletedAt)}` : ''}${payout.netProviderAmount !== undefined ? `, ${kr(payout.netProviderAmount)}` : ''}`
        : 'Ikke utbetalt',
    ],
    ['Stripe-referanse for utbetaling', payout?.stripeTransferId || payout?.stripeBankPayoutId],
  ]);

  // ── 3. Timeline and approvals ──────────────────────────────────────────────────────────────
  section(3, 'Godkjenninger og tidslinje');
  for (const item of e.timeline) rows([[at(item.at), item.text]]);
  for (const d of e.disputes) {
    sub(`Tvist i Jobblo: ${clip(d.title, 200)}`);
    rows([
      ['Åpnet', at(d.createdAt)],
      ['Status', d.status],
      ['Beskrivelse', clip(d.description, 1500)],
      ['Avtale mellom partene', d.agreement && `${d.agreement.status}`],
      [
        'Avgjørelse',
        d.resolution?.outcome &&
          `${d.resolution.outcome}${d.resolution.resolvedAt ? `, ${at(d.resolution.resolvedAt)}` : ''}${d.resolution.reason ? `: ${clip(d.resolution.reason, 600)}` : ''}`,
      ],
    ]);
  }
  for (const r of e.reviews) {
    sub('Anmeldelse');
    rows([
      ['Gitt', at(r.createdAt)],
      ['Vurdering', `${r.rating} av 5`],
      ['Kommentar', r.comment && clip(r.comment, 1000)],
    ]);
  }

  // ── 4. Chat ────────────────────────────────────────────────────────────────────────────────
  section(4, 'Chatten');
  if (!e.messages.length) L.text('Ingen meldinger.', { size: 9.5, color: C.muted });
  for (const m of e.messages) {
    L.keep(lineHeight(8.5) + lineHeight(9.5) + 4);
    L.text(`${at(m.at)} · ${m.who}`, { size: 8.5, font: 'bold', color: C.brand, gap: 0 });
    const extra = m.attachments.length ? ` [${m.attachments.length} vedlegg]` : '';
    L.text(`${clip(m.text) || ''}${extra}`.trim() || '(tom melding)', { size: 9.5, gap: 5 });
  }

  // ── 5. Photos ──────────────────────────────────────────────────────────────────────────────
  section(5, 'Bilder');
  const shown = e.photos.filter((p) => p.image);
  const missing = e.photos.filter((p) => !p.image);
  if (!e.photos.length) L.text('Ingen bilder.', { size: 9.5, color: C.muted });
  const cellW = (CONTENT_W - 14) / 2;
  const maxH = 230;
  for (let i = 0; i < shown.length; i += 2) {
    const pair = shown.slice(i, i + 2).map((p) => {
      const scale = Math.min(cellW / p.image.width, maxH / p.image.height);
      return { ...p, w: p.image.width * scale, h: p.image.height * scale };
    });
    const rowH = Math.max(...pair.map((p) => p.h)) + lineHeight(8.5) + 10;
    L.keep(rowH);
    const top = L.y;
    pair.forEach((p, col) => {
      const x = PAGE.margin + col * (cellW + 14);
      images.push(p.image);
      L.draw(imageOp(images.length - 1, x, top - p.h, p.w, p.h));
      L.draw(
        textOp(
          x,
          top - p.h - lineHeight(8.5) + 2,
          toWinAnsi(clip(`${p.label}${p.at ? `, ${at(p.at)}` : ''}`, 70)),
          { size: 8.5, color: C.muted }
        )
      );
    });
    L.y = top - rowH;
  }
  if (missing.length) {
    sub('Filer som ikke er vist her');
    for (const p of missing)
      L.text(`${p.label}: ${fileName(p.url)}`, { size: 9, color: C.muted, gap: 1 });
  }

  L.space(12);
  L.keep(30);
  L.text(
    'Dokumentet er laget av Jobblo fra lagrede data. Det inneholder ikke kontonummer, telefonnummer eller andre hemmelige opplysninger.',
    { size: 8, color: C.muted, gap: 0 }
  );

  return buildPdf(L.pages, {
    title: service?.title || 'Ordre',
    id: String(order._id),
    tag: 'Dokumentasjon fra Jobblo',
    header: 'Bankreklamasjon',
    footer: `Jobblo · Dokumentasjon for bankreklamasjon · Ordre ${order._id}`,
    docTitle: `Dokumentasjon for bankreklamasjon – ordre ${order._id}`,
    images,
  });
}

/** The whole pack for one incident: { pdf, filename, orderId } or null when not applicable. */
async function buildChargebackEvidence(incidentId) {
  const evidence = await collectChargebackEvidence(incidentId);
  if (!evidence) return null;
  for (const [i, photo] of evidence.photos.entries()) {
    photo.image = i < MAX_PHOTOS ? await loadPhoto(photo.url) : null;
  }
  return {
    pdf: renderChargebackEvidencePdf(evidence),
    filename: `jobblo-chargeback-${evidence.order._id}.pdf`,
    orderId: evidence.order._id,
  };
}

module.exports = {
  buildChargebackEvidence,
  collectChargebackEvidence,
  renderChargebackEvidencePdf,
};
