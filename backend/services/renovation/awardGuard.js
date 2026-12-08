const RenovationContract = require('../../models/RenovationContract');
const { payableKr } = require('./contractClauses');

/**
 * The SafePay award of a renovation project goes through its signed contract (renovation PDF
 * section 11). Both award paths call this before creating the order: the applicants page
 * (safepayController.createContract) and the chat (chatController.createContract). Without it,
 * the owner could award the job from the applicants page with no signed contract, at the listing
 * price (the customer's budget) instead of the price in the offer.
 *
 * Ordinary jobs (no `service.renovation.plan`) pass untouched, without a query.
 * `direct`: a direct hire ("Velg uten SafePay"), allowed only when the contract says direct
 * payment; a SafePay contract needs SafePay.
 * Returns `{ block }` (a 409 body) or `{ price }` (what the customer pays: the signed price, plus
 * VAT when it was without VAT; undefined for ordinary jobs).
 */
async function renovationAward({ service, workerId, requestId, direct = false }) {
  if (!service?.renovation?.plan) return {};
  const contract = await RenovationContract.findOne({ serviceId: service._id })
    .select('status businessId requestId terms.paymentTerms terms.price terms.vatIncluded')
    .lean();
  if (!contract || contract.status !== 'signed')
    return {
      block: {
        error: 'Avtalen må signeres av begge parter før dere går videre til SafePay.',
        code: 'RENOVATION_CONTRACT_REQUIRED',
      },
    };
  if (
    String(contract.businessId) !== String(workerId) ||
    (requestId && String(contract.requestId) !== String(requestId))
  )
    return {
      block: {
        error: 'Bare bedriften i den signerte avtalen kan velges for dette prosjektet.',
        code: 'RENOVATION_CONTRACT_MISMATCH',
      },
    };
  if (contract.terms?.paymentTerms === 'direct' && !direct)
    return {
      block: {
        error: 'Avtalen sier direkte betaling mellom partene, ikke SafePay.',
        code: 'RENOVATION_DIRECT_PAYMENT',
      },
    };
  if (contract.terms?.paymentTerms !== 'direct' && direct)
    return {
      block: {
        error: 'Avtalen sier betaling med SafePay. Velg SafePay.',
        code: 'RENOVATION_SAFEPAY_REQUIRED',
      },
    };
  return { price: payableKr(contract.terms) };
}

module.exports = { renovationAward };
