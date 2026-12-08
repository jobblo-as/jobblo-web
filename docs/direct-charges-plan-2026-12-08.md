# SafePay direct charges (point 2) — plan, 2026-12-08

Owner ke liye, Roman Urdu. Code aur fields English mein.

## Faisla

Client ka plan: Standard accounts + direct charges + manual payouts. Stripe docs ke mutabiq
Standard (full Dashboard) contractor manual schedule ke bawajood **khud payout** kar sakta hai, aur
disconnect karne pe platform ke controls reset ho jaate hain. Is liye owner ne 2026-12-08 ko yeh chuna:

- Contractor ka **naya** Stripe account: Express Dashboard, `losses.payments = stripe` (nuqsan ki
  zimmedari Stripe ki, Jobblo ki nahi), `fees.payer = application`, `requirement_collection = stripe`.
- Payout schedule **manual**, sirf platform payout banata hai (approve, 48h, dispute faisla).
- **Direct charge** contractor ke account pe, Jobblo ki SafePay fee `application_fee_amount`.
- Sab kuch admin switch `SAFEPAY_DIRECT_CHARGES_ENABLED` ke peeche, default **off**.

Stripe se confirm karna (owner): (1) Express Dashboard wala contractor khud payout na kar sake,
(2) `losses.payments = stripe` + `fees.payer = application` + Express Dashboard Norway mein allowed,
(3) manual schedule pe paisa kitne din account mein reh sakta hai (Norway, 90 din?).

## Kaise chalta hai

| Cheez           | Purana (platform)                          | Naya (direct)                                                                      |
| --------------- | ------------------------------------------ | ---------------------------------------------------------------------------------- |
| Charge          | Jobblo ke account pe                       | Contractor ke account pe (`stripeAccount`)                                         |
| Jobblo fee      | Paisa Jobblo pe hi rehta hai               | `application_fee_amount`                                                           |
| Approve pe      | `transfers.create`                         | `payouts.create` contractor ke account se                                          |
| Refund          | Jobblo ke account se (+ transfer reversal) | Contractor ke account se; poora refund pe fee bhi wapas (`refund_application_fee`) |
| Chargeback      | Jobblo pe                                  | Contractor ke account pe (Stripe liability)                                        |
| 20 000 kr limit | Lagti hai                                  | Nahi lagti                                                                         |

- Har order checkout pe apna model yaad rakhta hai: `Order.chargeModel` (`platform` / `direct`) aur
  `Order.chargeAccountId`. Purane orders hamesha purane tareeqe pe.
- Direct sirf tab: switch on **aur** contractor ka naya account tayyar. Warna purana tareeqa (limit ke saath).
- Naya account alag field mein: `User.stripeDirectAccountId(Test)`. Purana account purane orders ke
  payout ke liye rehta hai.
- Connected account ke events (checkout, refund, chargeback, payout) **Connect webhook** se aate hain:
  alag signing secret `STRIPE_CONNECT_WEBHOOK_SECRET` / `STRIPE_TEST_CONNECT_WEBHOOK_SECRET`.
  Event ka `account` order ke `chargeAccountId` se milna zaroori (warna reject).

## Stages

1. Buniyad: switch, model fields, `services/safepay/directCharges.js`.
2. Onboarding: switch on ho to naya account (Express + Stripe liability + manual payouts).
3. Checkout + confirmation + Connect webhook secret.
4. Payout (approve, 48h, dispute release) `payouts.create` se.
5. Refunds (dispute, 30 din, start deadline) contractor account se.
6. Chargebacks, admin incidents, diagnostics, finance.
7. UI: payout settings ka text, limit note sirf platform pe.

## Status (2026-12-08)

Code ho gaya, switch **off** hai. Kuch commit nahi hua.

- ✅ Stage 1-7 (upar wali list) code mein.
- ✅ Test: `backend/__tests__/directCharges.realmongo.test.js` (checkout, galat account/fee ka inkaar,
  payout, "paisa abhi available nahi" retry, refund + fee wapas, limit).
- ✅ 8 Dec: developer Connect Health aur finance batch sync ab direct accounts bhi dekhte hain
  (test: `backend/__tests__/connectDirectAccounts.realmongo.test.js`, e2e `developer-connect-direct.spec.js`).

## Switch on karne se pehle (owner)

1. Stripe se upar wale 3 sawal confirm.
2. Stripe Dashboard mein Connect webhook endpoint (same URL `/api/stripe/webhook`, "connected
   accounts" events), aur us ka secret server env mein `STRIPE_CONNECT_WEBHOOK_SECRET`
   (test: `STRIPE_TEST_CONNECT_WEBHOOK_SECRET`).
3. Test mode mein ek contractor ka naya account bana ke poora flow chalana (checkout, approve, refund).
4. Admin «Priser og grenser» mein switch on. Purane contractors ko payout settings mein
   «Sett opp ny utbetalingskonto» dikhega.
