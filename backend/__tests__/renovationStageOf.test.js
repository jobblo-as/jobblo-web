/** Scan3 A-12: a direct-payment order (`accepted`) is work in progress, an ended order ends the project. */
jest.mock('../models/JobRequest', () => ({}));
const { stageOf } = require('../controllers/admin/renovationAdminController');

const service = { status: 'in_progress', renovation: { acceptedRequestId: 'r1' } };
const signed = { status: 'signed' };

test.each([
  ['accepted', 'in_progress'],
  ['paid', 'in_progress'],
  ['awaiting_payment', 'payment'],
  ['completed', 'completed'],
  ['cancelled', 'cancelled'],
  ['declined', 'cancelled'],
])('order %s gives stage %s', (status, stage) => {
  expect(stageOf({ service, offerCount: 2, contract: signed, order: { status } })).toBe(stage);
});

test('no order yet: the contract decides', () => {
  expect(stageOf({ service, offerCount: 2, contract: signed, order: null })).toBe(
    'contract_signed'
  );
});
