# Pending kaam, size ke hisaab se (2026-12-08)

Owner ke liye, Roman Urdu. Size ka matlab:

- **Chhota:** kuch ghante, 1-3 files.
- **Medium:** 1-3 din, backend + web + app + tests.
- **Bara:** ek hafte ya zyada, ya paise ke code mein khatra.

Teen hisse hain: hamara kaam (code), aap ka kaam (owner), aur client (Abdi) ka kaam.

## 🔧 Hamara kaam (code)

### 🟢 Chhota

| #   | Kaam                                                                                                                                                                      | Kahan                                                                                               | Note                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | ✅ Ho gaya 8 Dec: job post karte waqt direct payment ki poori warning «Ved direkte betaling har du ikke SafePay-beskyttelse…» (direct payment pe SafePay ki hifazat nahi) | web `PackageStep.tsx`, app `ReviewStep.tsx`                                                         | SafePay switch off karte hi peela box: warning + «Vipps, bankoverføring eller kontant»                                                                                                        |
| 2   | ✅ Ho gaya 8 Dec: Stripe status profile page pe: «Ikke satt opp / Venter / Klar» (set up nahi / intezar / tayyar) + button                                                | web `PayoutStatusCard.tsx`, app `profile/index.tsx`                                                 | Web: apni profile pe card + button «/settings/payout». App: «Utbetalinger» row pe rangeen status                                                                                              |
| 3   | ✅ Ho gaya 8 Dec: App ke projects screen pe county filter «Fylke» (fylka/sooba)                                                                                           | app `renovation-projects.tsx`                                                                       | «Hele landet» (poora mulk) ya ek fylke; card pe «Shehar, Fylke»                                                                                                                               |
| 4   | ✅ Ho gaya 8 Dec: App mein SafePay 20 000 kr limit ka note                                                                                                                | app `ApplicantCard.tsx`, `job-applicants/[serviceId].tsx`                                           | Limit se oopar: note «SafePay kan brukes for oppdrag opp til 20 000 kr. Velg uten SafePay.» (SafePay 20 000 kr tak, baghair SafePay chunein) + SafePay button band, «Velg uten SafePay» khula |
| 5   | ✅ Ho gaya 8 Dec: Direct Vipps subscription band (naya start code se band, web button hata). Saath mein Haster/promotion bhi SafePay wale Vipps switch par                | backend `routes/subscriptionVipps.js`, `services/stripe/vippsCheckout.js`; web `MembershipPage.tsx` | Pehle ke Vipps subscription chalte rahenge; poora code baad mein jab koi khula na ho                                                                                                          |
| 6   | ✅ Ho gaya 8 Dec: Purane docs theek karna                                                                                                                                 | `payments-status.html`, `subscriptions-status.html`, `PRD.md`, `TASKS.md`                           | Vipps/promotion ka naya haal «8 Dec update» ke saath; purani tareekhein rakhi. `MEMORY.md` log hai, purani lines nahi badli                                                                   |

### 🟡 Medium

| #   | Kaam                                                                                        | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7   | ✅ Ho gaya 8 Dec: Direct job mein customer «betalt» (paid) mark kare                        | Ek button «Marker som betalt og ferdig» (paid aur ferdig mark karo), web + app. Order par `directPaidAt`; customer ki screen par «Betalt direkte <tareekh>»; provider ko notification                                                                                                                                                                                                                                                                                                                                                               |
| 8   | ⏸️ Baad mein (faisla 8 Dec): contacts khatam hon to extra contact ya upgrade ka offer       | iOS aur Android dono par In-App Purchase se banega, abhi nahi. Tab tak app sirf batati hai «Ingen kontakter igjen» (koi contact baqi nahi), koi kharidne ka button nahi (iOS par hamesha; Android par jab tak build mein `EXPO_PUBLIC_MEMBERSHIP_ENABLED` on na ho)                                                                                                                                                                                                                                                                                 |
| 9   | ✅ Ho gaya 8 Dec: Point 2: Connect Health aur finance sync naye direct accounts bhi dekhein | Developer Connect Health mein har account ki apni row (purana aur direct, «direct» badge), direct ke liye manual payout aur card payments check, rukka paisa sahi account par, DB flags sirf current account se compare. Detail `?account=direct\|platform`, resync sirf current par. Finance batch sync direct account ke bank payouts bhi laata hai                                                                                                                                                                                               |
| 10  | ✅ Ho gaya 8 Dec: Scan3 ke high bugs: A-1, A-2, P-1                                         | A-1: restriction ab alag field `Chat.restrictedAt` mein, order ke steps isay nahi mitate; restricted chat mein contract aur price bhi band; admin «Opphev begrensning» (restriction hatao, wajah ke saath). A-2: Stripe-hendelser par «Marker som kontrollert» (unmatched, refund, charge_refund); unmatched sirf tab band hota hai jab Stripe mein paisa poora refund ho chuka ho, phir customer dobara pay kar sakta hai. P-1: app direct hire ko job ke applicants screen par bhejti hai, aur kisi screen par direct hire ka dispute button nahi |

### 🔴 Bara

| #   | Kaam                                         | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11  | 🟡 Qadam 1 ho gaya 8 Dec: Øre mukammal karna | Faisla (owner): andar øre, API kroner hi bhejti rahe, DB se kroner delete nahi. Qadam 1: Stripe ki boundary ab `minorOf()` se øre twin padhti hai (twin ghalat ho to kroner, aur `[minor-mismatch]` log). Backfill ab ghalat twin bhi theek karta hai, aur `--apply` sirf local `*-test` DB par ya `--confirm-db=<naam>` ke saath chalta hai. Local test DB par chala kar dekha. Developer console > Migrations par «Backfill øre twins» batata hai ke kitna baqi hai. **Aap ka kaam:** production par backup, phir `node scripts/backfill-minor-amounts.js` (report), phir `--apply --confirm-db=<naam>`. **Baqi (hamara):** qadam 2: jab Migrations 0 dikhaye aur mismatch log khamosh rahe, to `minorOf` sirf twin par bharosa kare. Qadam 3: writers øre likhein, kroner sirf usi se bane |
| 12  | Scan3 ke baqi 44 bugs                        | Ek ek kar ke, har ek apne commit mein                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## 👤 Aap ka kaam (owner)

### 🟢 Chhota

- Server pe switch check karein: `SUBSCRIPTION_V2_ENTITLEMENTS_ENABLED` aur `FREE_PRIVATE_JOBS_UNDER_10000`. Yeh on na hon to contact rules nahi chalte.
- Admin mein plans theek karein. DB mein abhi purane numbers hain («Plus» 15, «Pro» 35, Start 8 / 49 kr).
- Admin mein 2G = 260 320 kr daalein.
- Stripe tax rate ID env mein set karein.

### 🟡 Medium

- Staging pe ek chargeback pe «Last ned dokumentasjon» (documents download) chala ke dekhein. Asli Azure ke saath test nahi hua.
- Phone pe test, khas kar app ki landing page.

### 🔴 Bara

- Point 2: Stripe se 3 sawal confirm karein, phir Connect webhook aur secret set karein, test mode mein poora flow chalayein, aur aakhir mein switch on karein.

## 🧑‍💼 Client (Abdi) ka intezar

Yeh hamare haath mein nahi:

- Painting ke naye rates. Aane pe config mein sirf number badalna hai (chhota).
- Lawyer: contract clauses, user terms, SafePay terms, privacy policy. Lawyer ke badlaav aane pe text badalna (chhota se medium).
- Stripe Vipps preview approval. Approve hone pe admin switch on karna (chhota).
- FINN ki ijazat. Na mile to FINN code hatana (chhota).
- Byggblankett: Standard Norge ka jawab.
- Idura BankID: launch ke baad env set karna (chhota).

## Faisle jo aap ke paas hain

- Contact hamesha applicant ka kat-ta hai; spec kehta hai jo chat shuru kare us ka. Badalna ho to medium kaam.
- Poore kamre ki painting abhi per kamra hai. Per m² karni ho to chhota kaam, lekin client se rates chahiye.

## Mashwara

Pehle chhote 2-4 (client ko nazar aate hain; 1 ho gaya), phir medium 10 (Scan3 ke high bugs), phir medium 7.
