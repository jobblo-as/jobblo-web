/**
 * The renovation contract's clauses (services/renovation/contractClauses.js): they follow the
 * payment terms, VAT and size of the job, and the withdrawal period decides when the customer
 * must ask for an early start.
 */
const { buildClauses, startsInsideWithdrawal } = require('../services/renovation/contractClauses');
const settings = require('../services/config/settings');

const text = (clauses, key) => clauses.find((c) => c.key === key)?.paragraphs.join(' ');

describe('buildClauses', () => {
  it('SafePay: pay before the work, paid out on approval in Jobblo; disputes in Jobblo', () => {
    const c = buildClauses({ paymentTerms: 'safepay', vatIncluded: true, price: 100000 });
    expect(text(c, 'payment')).toMatch(/før arbeidet starter/);
    expect(text(c, 'payment')).toMatch(/tvist i Jobblo/);
    expect(text(c, 'handover')).toMatch(/godkjenner det i Jobblo\. Da utbetales/);
  });

  it('direct: Jobblo not in the payment, paid when done unless agreed, an invoice', () => {
    const c = buildClauses({ paymentTerms: 'direct', vatIncluded: true, price: 100000 });
    expect(text(c, 'payment')).toMatch(/Jobblo er ikke involvert/);
    expect(text(c, 'payment')).toMatch(/spesifisert faktura/);
    expect(text(c, 'payment')).not.toMatch(/SafePay/);
  });

  it('says whether the price includes VAT', () => {
    expect(
      text(buildClauses({ paymentTerms: 'safepay', vatIncluded: false, price: 1 }), 'price')
    ).toMatch(/uten merverdiavgift\. Merverdiavgift kommer i tillegg/);
  });

  it('names Byggblankett 3501 from 2 G up (admin setting, default 260 000 kr)', () => {
    const at = (price) => buildClauses({ paymentTerms: 'safepay', vatIncluded: true, price });
    expect(text(at(259_999), 'large_project')).toBeUndefined();
    expect(text(at(260_000), 'large_project')).toMatch(/Byggblankett 3501/);
    // The admin moves the line (G changes each May).
    const spy = jest
      .spyOn(settings, 'getSettingSync')
      .mockImplementation((key) => (key === 'RENOVATION_LARGE_PROJECT_KR' ? 300_000 : undefined));
    try {
      expect(text(at(299_999), 'large_project')).toBeUndefined();
      expect(text(at(300_000), 'large_project')).toMatch(/Byggblankett 3501/);
    } finally {
      spy.mockRestore();
    }
  });

  it('always covers defects (5 years on real property), cancellation, withdrawal and disputes', () => {
    const c = buildClauses({ paymentTerms: 'direct', vatIncluded: true, price: 1 });
    expect(text(c, 'defects')).toMatch(/fem år etter overtakelsen/);
    expect(text(c, 'cancellation')).toMatch(/avbestille/);
    expect(text(c, 'withdrawal')).toMatch(/14 dager/);
    expect(text(c, 'disputes')).toMatch(/Forbrukerklageutvalget/);
  });
});

describe('startsInsideWithdrawal', () => {
  const signedOn = new Date('2026-12-01T15:00:00Z');
  it('is true for a start before 14 days have passed, false from day 14', () => {
    expect(startsInsideWithdrawal(new Date('2026-12-14T00:00:00Z'), signedOn)).toBe(true);
    expect(startsInsideWithdrawal(new Date('2026-12-15T00:00:00Z'), signedOn)).toBe(false);
  });
});
