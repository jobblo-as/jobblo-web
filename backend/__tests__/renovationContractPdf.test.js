// The renovation contract PDF (services/renovation/contractPdf.js) as plain bytes: text runs,
// æøå, page numbers and the branding. The visual layout itself is checked by rendering samples.
const { renderContractPdf, toWinAnsi, wrap } = require('../services/renovation/contractPdf');
const { buildClauses } = require('../services/renovation/contractClauses');

const terms = (over = {}) => ({
  title: 'Oppussing av bad og kjøkken',
  address: { street: 'Storgata 12', postalCode: '0155', city: 'Oslo' },
  customer: { name: 'Kari Nordmann', email: 'kari@example.no', phone: '41234567' },
  business: { name: 'Bjørn', companyName: 'Bygg Bjørn AS', orgNumber: '912345678' },
  work: {
    includes: 'Riving.\nNy membran.',
    areas: [{ label: 'Bad', scope: 'Full', quality: 'Standard' }],
    home: { sizeM2: 82 },
  },
  price: 250000,
  vatIncluded: true,
  paymentTerms: 'safepay',
  startDate: new Date('2027-01-11T08:00:00Z'),
  endDate: new Date('2027-02-01T08:00:00Z'),
  clauses: buildClauses({ paymentTerms: 'safepay', vatIncluded: true, price: 250000 }),
  notice: 'Jobblo er ikke part i avtalen.',
  ...over,
});
const text = (contract, opts) => renderContractPdf(contract, opts).toString('latin1');

describe('renovation contract PDF', () => {
  it('ASCII stays ASCII; Norwegian letters are WinAnsi; odd spaces become plain spaces', () => {
    // A broken space class once turned every ASCII letter into a space (blank PDFs).
    expect(toWinAnsi('Ab 1')).toEqual([0x41, 0x62, 0x20, 0x31]);
    expect(toWinAnsi('æøåÆØÅ')).toEqual([0xe6, 0xf8, 0xe5, 0xc6, 0xd8, 0xc5]);
    expect(toWinAnsi('1 000 kr')).toEqual(toWinAnsi('1 000 kr'));
    expect(toWinAnsi('–…')).toEqual([0x96, 0x85]);
  });

  it('wraps to the width and never loses a word', () => {
    const lines = wrap('ord '.repeat(60).trim(), 10, false, 200);
    expect(lines.length).toBeGreaterThan(3);
    const back = lines.map((l) => String.fromCharCode(...l)).join(' ');
    expect(back.split(' ').filter(Boolean)).toHaveLength(60);
  });

  it('a draft: title, status, parties, price, branding and page numbers on every page', () => {
    const pdf = text({ _id: 'c1', status: 'draft', terms: terms(), signatures: {} });
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain('(Avtale om oppussing)');
    expect(pdf).toContain('UTKAST');
    expect(pdf).toContain('Storgata 12');
    expect(pdf).toContain('250 000 kr inkl. mva.');
    // The Jobblo logo (backend/assets/jobblo-wordmark.png) as an image with a soft mask, drawn
    // on every page.
    expect(pdf).toContain('/Subtype /Image /Width 340 /Height 128 /ColorSpace /DeviceRGB');
    expect(pdf).toContain('/SMask');
    expect(pdf.split('/Logo Do').length - 1).toBe(Number(/\/Count (\d+)/.exec(pdf)[1]));
    const pages = Number(/\/Count (\d+)/.exec(pdf)[1]);
    expect(pages).toBeGreaterThan(1);
    for (let i = 1; i <= pages; i += 1) expect(pdf).toContain(`(Side ${i} av ${pages})`);
    // æøå as octal escapes in WinAnsi (\346 = æ, \370 = ø).
    expect(pdf).toContain('kj\\370kken');
    // Room to sign a printed copy.
    expect(pdf).toContain('(Signatur)');
  });

  it('without VAT, direct payment, signed with BankID, and the BankID signing copy', () => {
    const excl = text({
      _id: 'c2',
      status: 'draft',
      terms: terms({ price: 180000, vatIncluded: false, paymentTerms: 'direct' }),
      signatures: {},
    });
    expect(excl).toContain('180 000 kr eks. mva.');
    expect(excl).toContain('Totalt med 25 % mva: 225 000 kr');
    expect(excl).toContain('Direkte mellom partene');

    const signedAt = new Date('2026-12-01T13:05:00Z');
    const signed = text({
      _id: 'c3',
      status: 'signed',
      signedAt,
      documentHash: 'ab'.repeat(32),
      terms: terms(),
      signatures: {
        customer: { signedAt, name: 'Kari Nordmann', method: 'bankid', verifiedName: 'KARI' },
        business: { signedAt, name: 'Bjørn', method: 'bankid', verifiedName: 'BJØRN' },
      },
    });
    expect(signed).toContain('Signert av begge parter');
    expect(signed).toContain('Signert med BankID');
    // ( ) are escaped inside a PDF string.
    expect(signed).toContain(`Dokument-hash \\(SHA-256\\): ${'ab'.repeat(32)}`);
    expect(signed).not.toContain('(Signatur)');

    const forSigning = text(
      { _id: 'c4', status: 'draft', terms: terms(), signatures: {} },
      {
        forSigning: true,
      }
    );
    expect(forSigning).toContain('Til signering med BankID');
    expect(forSigning).toContain('Signeres med BankID');
  });
});
