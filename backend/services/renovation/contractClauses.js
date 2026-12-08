/**
 * The clauses of the renovation contract (services/renovation/contract.js), written for the
 * Jobblo flow: SafePay holds the money until the customer approves the work in the app, and that
 * approval is the handover (overtakelse). The text depends on payment terms, VAT and price, so it
 * is rebuilt when the customer changes payment terms, and stored with the terms (the hash covers
 * it): a signed contract keeps the words both parties signed.
 *
 * DRAFT: written from håndverkertjenesteloven, angrerettloven and Forbrukerrådet's contract for
 * craftsman services, without copying them. A lawyer must check the wording before launch.
 */

// 2 G (folketrygdens grunnbeløp): the usual line between Standard Norge's small-work form
// (Byggblankett 3502) and the larger one (3501). Admin setting RENOVATION_LARGE_PROJECT_KR, so it
// follows G each May without a deploy. Only the form's name is used, never its text.
const settings = require('../config/settings');
const largeProjectKr = () => settings.getSettingSync('RENOVATION_LARGE_PROJECT_KR');
const WITHDRAWAL_DAYS = 14;

/** The clauses for these terms: [{ key, title, paragraphs }]. */
function buildClauses({ paymentTerms, vatIncluded, price }) {
  const safePay = paymentTerms === 'safepay';
  const clauses = [
    {
      key: 'scope',
      title: 'Arbeidets omfang',
      paragraphs: [
        'Arbeidet omfatter det som står under «Arbeidet» og «Inkludert i prisen». Arbeid og materialer som ikke er nevnt der, er ikke med i prisen.',
        'Oppdragstaker skaffer materialene som er med i prisen, med mindre annet er avtalt skriftlig i Jobblo-chatten.',
        'Arbeidet skal utføres fagmessig og i samsvar med gjeldende krav. Arbeid som krever sertifisert fagperson, for eksempel våtrom, elektro og rør, skal utføres av noen med slik godkjenning.',
      ],
    },
    {
      key: 'price',
      title: 'Pris',
      paragraphs: [
        vatIncluded === false
          ? 'Prisen er en fast pris for arbeidet som er beskrevet, uten merverdiavgift. Merverdiavgift kommer i tillegg.'
          : 'Prisen er en fast pris for arbeidet som er beskrevet, inkludert merverdiavgift.',
        'Tilleggsarbeid betales bare når det er avtalt skriftlig i Jobblo-chatten før det utføres, med pris.',
      ],
    },
    {
      key: 'payment',
      title: 'Betaling',
      paragraphs: safePay
        ? [
            'Oppdragsgiver betaler hele beløpet med SafePay i Jobblo før arbeidet starter. Beløpet holdes av betalingsløsningen og utbetales ikke til oppdragstaker før oppdragsgiver har godkjent arbeidet (se «Overtakelse»).',
            'Er partene uenige om arbeidet før godkjenning, kan saken meldes som tvist i Jobblo. Beløpet holdes til saken er avklart.',
          ]
        : [
            'Betaling skjer direkte mellom partene. Jobblo er ikke involvert i betalingen.',
            'Uten annen skriftlig avtale betales hele beløpet når arbeidet er ferdig og overtatt. Avtales delbetalinger, skal de stå i Jobblo-chatten og ikke være større enn verdien av arbeidet som er utført.',
            'Oppdragstaker skal gi en spesifisert faktura.',
          ],
    },
    {
      key: 'time',
      title: 'Tid og varsling',
      paragraphs: [
        'Oppstart og ferdigdato står i avtalen. Oppdragstaker skal varsle oppdragsgiver uten ugrunnet opphold hvis arbeidet blir forsinket, med årsak og ny ferdigdato.',
        'Oppdragsgiver skal gi oppdragstaker tilgang til boligen til avtalte tider.',
      ],
    },
    {
      key: 'changes',
      title: 'Endringer',
      paragraphs: [
        'Endringer i arbeidet avtales skriftlig i Jobblo-chatten før de utføres, med pris og eventuell ny ferdigdato.',
      ],
    },
    {
      key: 'delay',
      title: 'Forsinkelse',
      paragraphs: [
        'Blir arbeidet forsinket av grunner oppdragstaker har ansvar for, gjelder håndverkertjenestelovens regler om forsinkelse, blant annet retten til å holde tilbake betaling, kreve erstatning og i alvorlige tilfeller heve avtalen.',
        'Partene kan i tillegg avtale dagmulkt skriftlig i Jobblo-chatten.',
      ],
    },
    {
      key: 'handover',
      title: 'Overtakelse',
      paragraphs: safePay
        ? [
            'Når oppdragstaker melder arbeidet ferdig i Jobblo, går partene over arbeidet sammen.',
            'Arbeidet er overtatt når oppdragsgiver godkjenner det i Jobblo. Da utbetales beløpet til oppdragstaker.',
            'Mangler som oppdages ved overtakelsen, noteres i Jobblo-chatten med en frist for utbedring.',
          ]
        : [
            'Når arbeidet er ferdig, går partene over det sammen, og arbeidet regnes da som overtatt.',
            'Mangler som oppdages ved overtakelsen, noteres i Jobblo-chatten med en frist for utbedring.',
          ],
    },
    {
      key: 'defects',
      title: 'Mangler og reklamasjon',
      paragraphs: [
        'Oppdragstaker skal rette mangler ved arbeidet uten ekstra kostnad for oppdragsgiver.',
        'Oppdragsgiver må si fra (reklamere) innen rimelig tid etter at mangelen ble eller burde ha blitt oppdaget. For arbeid på fast eiendom er den absolutte fristen fem år etter overtakelsen, etter håndverkertjenesteloven.',
      ],
    },
    {
      key: 'cancellation',
      title: 'Avbestilling',
      paragraphs: [
        'Oppdragsgiver kan avbestille arbeidet før det er fullført. Oppdragstaker har da krav på betaling for arbeid som er utført og nødvendige kostnader, etter reglene i håndverkertjenesteloven.',
      ],
    },
    {
      key: 'withdrawal',
      title: 'Angrerett',
      paragraphs: [
        `Avtalen er inngått gjennom Jobblo, uten at partene møttes i et forretningslokale. Oppdragsgiver har da angrerett i ${WITHDRAWAL_DAYS} dager etter at avtalen ble inngått, etter angrerettloven.`,
        'Skal arbeidet starte før angrefristen er ute, må oppdragsgiver be uttrykkelig om det. Går oppdragsgiver fra avtalen etter at arbeidet har startet, betales en forholdsmessig del av prisen for arbeidet som er utført.',
      ],
    },
    {
      key: 'disputes',
      title: 'Tvister',
      paragraphs: [
        'Partene skal først prøve å løse uenighet seg imellom. Oppdragsgiver kan få hjelp av Forbrukerrådet, og saken kan bringes inn for Forbrukerklageutvalget.',
      ],
    },
  ];
  if (price >= largeProjectKr())
    clauses.push({
      key: 'large_project',
      title: 'Store prosjekter',
      paragraphs: [
        'For større byggearbeid finnes standardkontrakten Byggblankett 3501 fra Standard Norge (standard.no). Partene kan velge å bruke den i tillegg til denne avtalen.',
      ],
    });
  return clauses;
}

/**
 * A stored contract's clauses. Contracts made before the clauses existed have only
 * `changesAndDelays`: shown as one clause, unchanged, since that is what they were signed with.
 */
const clausesOf = (terms) =>
  terms?.clauses?.length
    ? terms.clauses
    : terms?.changesAndDelays?.length
      ? [{ key: 'changes', title: 'Endringer og forsinkelser', paragraphs: terms.changesAndDelays }]
      : [];

/** Whether work would start inside the withdrawal period counted from `signedOn`. */
const startsInsideWithdrawal = (startDate, signedOn = new Date()) =>
  new Date(startDate).getTime() <
  Math.floor(signedOn.getTime() / 86400000) * 86400000 + WITHDRAWAL_DAYS * 86400000;

/**
 * What the customer pays in kroner: the price, plus 25 % VAT when the offer was without VAT
 * ("eks. mva."). The award (awardGuard) and the chat's agreed price use this; the stored terms
 * keep the price as offered.
 */
const payableKr = (terms) =>
  terms?.vatIncluded === false ? Math.round(terms.price * 1.25) : terms?.price;

module.exports = {
  buildClauses,
  clausesOf,
  payableKr,
  startsInsideWithdrawal,
  WITHDRAWAL_DAYS,
};
