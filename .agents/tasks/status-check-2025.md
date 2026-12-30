# Jobblo Status Check — Investigation Report

> Generated: 2025-07-11  
> Branch examined: `fixed/bug-2026-12-29` (one commit ahead of `origin/main`)  
> Sources: `docs/MEMORY.md`, `docs/TASKS.md`, `git log`, backend controllers/routes/models, frontend pages/components, jobblo-app routes

---

## Summary (direct answer)

| Item | Status |
|---|---|
| a. Monthly competition "Post a job and win" | **Done** — correctly implemented, not yet enabled in DB |
| b. Clean layout | **Partial** — design system exists and landing is clean, known mismatches remain in DESIGN.md §4 |
| c. Vipps via Stripe | **Partial** — code is ready behind an admin switch, waiting on Stripe's Vipps private preview approval |
| d. Remove calculator | **Done** — removed from web, app, routes, menus; renovation *marketplace* kept intentionally |
| e. Clean landing page | **Done** — CampaignExperience + hero + SafePayExplainer + single CTA; BankID logo in trust bar |
| f. Bug fixes | **Partial** — several known bugs still open in TASKS.md P0/P1 |

---

## 1. What has already been built (from MEMORY.md + git log)

The main production branch (`origin/main`, tag `v2026.12.08-0030b2de`) contains:

- SafePay escrow with fee-on-top (customer pays), direct payment option, dispute flow
- Subscription V2 (flags off — not production-ready)
- BankID login via Idura
- Stripe Connect for provider payouts
- Admin dashboard: subscribers, plans pricing, finance KPIs, contacts, promotions, business settings
- Mobile app (Expo SDK 58): jobs, chat, SafePay, apply flow, Stripe Connect, push notifications
- Renovation *project marketplace* (businesses send offers on renovation projects, BankID contract)
- Security Intelligence system (merged, production rollout pending legal)

The current working branch (`fixed/bug-2026-12-29`) adds on top:

- Monthly competition system (all 6 user-requested features: banner, popup, backend draw, admin panel, one-entry-per-user, Konkurranseregler page)
- Calculator removal (web + app + routes)
- Campaign experience wired into landing page and app home/welcome screens

---

## 2. Item-by-item assessment

### a. Monthly competition "Post a job and win"

**Status: Done**

Every piece the user requested is present and well-structured.

**Backend draw logic** (`backend/services/campaign/competition.js`):
- One entry per user per month — the pipeline groups by `userId` over `createdAt` within `monthBounds(month)` using Europe/Oslo timezone
- Active job required — only `status: 'open'` jobs counted; deleted/closed jobs excluded
- Fake job exclusion — `JobReport` lookup filters out jobs with open `fake_job` or `scam_or_fraud` reports
- BankID only — `identityVerification.provider === 'idura'` and `scheme === 'no_bankid'` required
- Immutable draw — `CampaignDraw.create(...)` with a SHA-256 `candidateHash` over all eligible `userId:serviceIds`; 10 winners via reservoir sampling
- Logged — `logActivity` writes `competition_draw_run` to `AdminActivity` with entry count, eligible count, prize, winner count, and candidate hash

**Winner count and prize**: 10 winners × 1,500 NOK (`WINNER_COUNT = 10`, `PRIZE_NOK = 1500` in `competition.js`). The user's request said "10 winners × 1,500 NOK" — this matches exactly.

**Admin panel** (`frontend/src/pages/SuperAdminDashboard/CampaignCompetitionPanel.tsx`):
- Lists all entries with eligibility status and exclusion reason labels
- "Kjør trekning" button (disabled until: campaign enabled + rules approved + month ended + ≥10 eligible)
- Shows winners after draw is run
- Routes: `GET /api/admin/competitions/:month/entries`, `POST /api/admin/competitions/:month/draw`

**Banner + popup** (`frontend/src/components/landing/CampaignExperience.tsx`):
- Dark green banner (`#122A1C`) at top of landing page, before hero
- Popup: shown once per visitor (`popupOncePerVisitor` flag stored in `localStorage`), delayed by configurable ms, closes via button/backdrop/escape
- A/B variant text assigned by HMAC on `visitorId` — deterministic, no flicker
- CTA button links to `/Publish-job`; terms link to `/konkurranseregler?campaignId=...`

**App support** (`jobblo-app/app/(auth)/welcome.tsx`, `jobblo-app/app/(app)/index.tsx`):
- `CampaignExperience` component used in both welcome and home screens
- AsyncStorage for the one-time popup flag; impression/click/close events tracked

**Konkurranseregler page** (`frontend/src/pages/CampaignTermsPage.tsx`):
- Route `/konkurranseregler?campaignId=...` renders `kind === 'monthlyCompetition'` → heading "Konkurranseregler"
- Route `/kampanjevilkar` renders "Kampanjevilkår" for generic promotions
- Both use `GET /api/campaigns/terms?campaignId=`; for competitions, only shown when `rulesApproved === true`

**Validation guards**:
- Competition cannot be enabled until `rulesApproved === true`
- Draw cannot run until month has ended (`bounds.endExclusive <= now`)
- Requires ≥10 eligible entries
- Month cannot be changed after enabling or drawing

**Issue noticed**: New campaigns start `enabled: false` by design (documented in MEMORY.md: "New campaigns stay disabled until final rules are approved"). Prize payout is NOT automated — admin must pay winners manually. This is correct per MEMORY.md ("Prize payout is not automated; admin must handle it separately") but the user should know this explicitly.

**Tests**: `backend/__tests__/campaignCompetition.test.js`, `campaignController.test.js`, `campaignIndexes.test.js` — cover draw logic, Europe/Oslo DST boundaries, eligibility pipeline, A/B assignment.

---

### b. Clean layout

**Status: Partial**

A formal design system exists in `docs/DESIGN.md` with tokens, type scale, spacing, and colour roles. The landing page and admin dashboard follow it consistently.

**What's done:**
- Design tokens in `design-tokens/tokens.json` → generated CSS/TS for web and app
- Brand constants (`CONTAINER`, `SECTION`, `DISPLAY`, `CARD`, etc.) in `frontend/src/theme/brand.ts`
- Landing page uses generous spacing (`py-16 sm:py-20`), large type (Inter Display, `clamp 2–3.5rem` hero), no decorative boxes
- TrustBar, SafePayExplainer, HomeHero all use consistent color tokens
- App dark mode tokens and semantic classes throughout

**What remains (from DESIGN.md §4 and TASKS.md):**
- `components/Ui/button` vs `Ui/Button` filename casing clash (affects imports on case-sensitive systems)
- `index.css` has unlayered `body{background:#f6f1e8}` that conflicts with `bg-background`
- `brand.ts` `CARD` uses `rounded-3xl` and `SECTION` spacing differs from the brief
- Web dark mode toggle not built (tokens exist but no UI switch — in TASKS.md P2)
- Three toast libraries installed (react-hot-toast, sonner, react-toastify) — not unified
- ESLint backlog: ratchet at 56 errors (TASKS.md P1)
- antd theme orange `#ea7e15` still referenced in some places

**App-specific**: "Clean layout" across app — TASKS.md lists branch `fix/job-page-profile-ui` (2026-11-18) as not yet device-tested. Android responsive screen recordings also listed as still needed.

---

### c. Vipps via Stripe

**Status: Partial — code ready, approval pending**

**What's built** (`backend/services/stripe/vippsCheckout.js`):
- `stripeVipps()` reads admin setting `SAFEPAY_VIPPS_ENABLED` from `GlobalConfig`
- When on: adds `payment_method_types: ['card', 'vipps']` and uses the Stripe Vipps preview API version (`2026-11-18.preview; vipps_preview=v1`)
- Graceful fallback: if Stripe refuses the Vipps session, retries without Vipps under a separate idempotency key
- Covers SafePay checkout (`SafePayCheckoutController.js`, lines 573 and 1154), Haster/urgent promotions, and regular promotion purchases

**TrustBar** (`frontend/src/components/landing/TrustBar.tsx`): Vipps logo shown only when `VIPPS_PAYMENT_LIVE` public setting is on ("Vis Vipps-logo"; admin decision 2026-12-07). Currently off.

**What's missing / blocked:**
- Stripe has not yet approved the Vipps private preview for the Jobblo account — this is an external dependency, not a code task
- Once Stripe approves: admin turns on `SAFEPAY_VIPPS_ENABLED` in business settings → Vipps appears at checkout; no code change needed
- TASKS.md (P2): "Checkout par Vipps: code tayyar (admin switch, SafePay + Haster + Fremheving, 8 Dec); baqi Stripe Vipps private preview approval, test mode check, phir switch on."

**Vipps subscriptions**: old Vipps subscription agreements are maintained (`subscriptionVipps.js`) but new ones cannot be started — subscriptions are card-only by owner decision (2026-12-07).

**Action required**: Owner needs to follow up with Stripe on Vipps private preview approval status.

---

### d. Remove the calculator

**Status: Done**

The calculator (Oppussingskalkulator) has been removed in the current branch. The diff from `origin/main` to `HEAD` shows:

**Deleted files:**
- `frontend/src/pages/RenovationPlannerPage/RenovationPlannerPage.tsx` — the main calculator page
- `frontend/src/pages/RenovationPlannerPage/SharedRenovationPlanPage.tsx` — shared plan viewer
- `frontend/src/pages/RenovationPlannerPage/DraftsSavedDialog.tsx`
- `frontend/src/pages/RenovationPlannerPage/parts.tsx`
- `frontend/src/features/renovation/planState.ts` — calculator state
- `frontend/src/features/renovation/toJobDrafts.ts` — calculator → drafts bridge
- `frontend/src/components/landing/RenovationTeaser.tsx` — landing page promo section
- `backend/services/renovation/finn.js` — FINN fetch API
- `backend/__tests__/renovationPlanner.test.js`, `renovationFinn.test.js`, `renovationPlans.realmongo.test.js`
- `jobblo-app/app/(app)/renovation.tsx` — app calculator tab
- `jobblo-app/src/features/renovation/planState.ts`, `parts.tsx`, `DraftsSavedSheet.tsx`, `toJobDrafts.ts`

**Removed routes:**
- `/oppussingskalkulator` removed from `frontend/src/routing/Routes.tsx`
- `/oppussingskalkulator/delt/:shareId` removed
- AI renovation-facts endpoint removed from `backend/routes/ai.js`
- `RenovationPlan` CRUD removed from `backend/routes/renovation.js`
- Calculator tab removed from `jobblo-app/app/(app)/_layout.tsx`

**What is KEPT intentionally** (the renovation *project marketplace*):
- `/oppussing` — browse renovation projects, send offers, sign contracts
- `RenovationAdminPage`, `RenovationAdminDetailPage` — admin oversight
- `renovation-projects.tsx`, `renovation-offers.tsx`, `renovation-contract.tsx` in app
- `backend/routes/renovation.js` — marketplace endpoints only (offers, contracts, BankID signing)
- `RenovationPlan` model — kept for account-deletion cleanup only

**E2E coverage**: `frontend/e2e/landing-renovation.spec.js` updated to verify `/oppussingskalkulator` returns 404; `renovation-planner.spec.js` deleted.

**Menu/footer**: No calculator links remain. `Header.tsx` nav items are: Finn oppdrag, Slik fungerer det, Priser (signed out); Hjem, Søkere, Oppussing, Medlemskap, Meldinger, Varsler, Profil (signed in). "Oppussing" links to `/oppussing` (the marketplace), not the calculator.

---

### e. Clean landing page

**Status: Done**

Landing page (`frontend/src/pages/LandingPage/LandingPage.tsx`) renders in this exact order:

1. `CampaignExperience` — campaign banner + one-time popup (competition banner at top ✓)
2. `HomeHero` — headline, search field, category pills, "Legg ut oppdrag" CTA
3. `TrustBar` — moving strip with Apple Pay, BankID, Stripe logos (Vipps once live)
4. `Categories` — "Hva trenger du hjelp til?"
5. `SafePayExplainer` — "Er pengene mine trygge?" — 3-step escrow flow
6. `HowItWorks` — how the platform works
7. AdSense slot (only if cookie consent accepted and env var set)
8. `Jobs` — live job listings
9. `CTABand` — single "Legg ut oppdrag" button (white on dark green)

**Matching the user's requirements:**
- ✅ Free to post jobs — `CTABand`: "Gratis å registrere seg"
- ✅ SafePay — `SafePayExplainer` owns a full inverted dark-green section
- ✅ BankID — `TrustBar` shows BankID logo
- ✅ Local help — categories and job listings
- ✅ Competition banner at top — `CampaignExperience` is first
- ✅ Single CTA button — `CTABand` has one primary "Legg ut oppdrag" and one secondary "Finn oppdrag"

**Gap noted**: The old "Velg uten SafePay" flow means jobs are not all escrow-protected, so the landing's SafePay claims are accurate for jobs that use it but users can opt out. This is by owner decision (2026-11-25) and does not need a fix — just awareness.

The landing page is cleaner than the requirements specified: the old AdSense slot that rendered for every visitor is now conditional; the renovation teaser section ("04 — Oppussing") is gone; "Nakli anmeldelser" page is gone.

---

### f. Bug fixes

**Status: Partial — specific known bugs remain open**

Bugs still open in `docs/TASKS.md`:

**P0 (critical):**
- `STRIPE_WEBHOOK_SECRET` (live) not confirmed set → webhook health check endpoint exists but not verified
- `persistConnectAccount` does not save `restricted` status — Stripe Connect providers stuck in restricted state silently
- Order `6a982fc4…` (36 NOK, never paid out) — needs manual investigation
- SafePay fee double-charged: backend deducts 3% from provider; app shows customer also pays ~3% — product owner needs to confirm one source of truth
- Subscription V2: 5 open fault tickets (F-01 to F-07/F-08), flags kept OFF

**P1:**
- Job with 100-request cap bug (bug 4) — fix and test not done
- `persistConnectAccount` `restricted` — listed twice, confirmed unfixed
- System notifications: `markAllAsRead` skips system notifications
- `getAllReviews` pagination missing
- `/Publish-job/:id` contact fields prefill missing
- Frontend `chat-error` socket event not handled
- Branch `fix/job-page-profile-ui` device tests not done
- npm audit: mongoose 8.24.10, fast-xml-parser unpatched
- `orderController`/`browseController` fixes not deployed to production
- Session revoke does not close push tokens or sockets

**Bugs fixed (confirmed in MEMORY.md 2026-11-18 to 2026-12-29):**
- iOS push notifications never worked (fixed 2026-11-20)
- Job card 0-height on iPhone (fixed 2026-11-20)
- Camera shutter one-tap (fixed 2026-11-18)
- accepted applicant could re-apply (fixed 2026-11-18)
- Photo upload stuck "Lagrer…" (fixed 2026-11-19)
- Account switch showed stale draft form (fixed 2026-11-19)
- Legg ut category AI skeleton (fixed 2026-11-19)
- ConfirmDialog button overflow (fixed 2026-11-19)
- Dark mode regressions across SafePay, Utbetalinger, SafePayHistory, Godkjenn/utbetal (fixed 2026-11-19)
- Developer console "Response cache" jhoota Degraded (fixed 2026-11-20)
- Renovation plan state unused checks (fixed 2026-12-29 — current branch)

---

## 3. Implementation quality notes

### Competition: potential issue
The `competition.js` pipeline matches `Service` documents by `createdAt` in the month, then checks `status === 'open'`. If a user creates a job in January and it is `open` in February's draw window, it qualifies. This is correct per the spec ("active at the draw") but the pipeline groups by the **posting month** then checks active status at query time. The spec says "job must be real and still active at the draw" — this is correctly implemented.

### Vipps logo readiness
`TrustBar` uses `usePublicSettings` to read `VIPPS_PAYMENT_LIVE`. The setting key is `VIPPS_PAYMENT_LIVE` but the backend settings list (`backend/services/config/settings.js`) needs to be verified to contain this key. The code path works but the key's existence in `GlobalConfig` on production should be confirmed before the Stripe approval arrives.

### Competition not yet enabled
MEMORY.md documents: "New campaigns stay disabled until final rules are approved." The admin must:
1. Create a campaign of type `monthlyCompetition`, set the month
2. Write the final rules text in the disclaimer field
3. Toggle "Reglene er godkjent"
4. Toggle "Publiser kampanjen"

The CTA and popup will not appear until step 4.

### Calculator: renovation.js still has estimate/catalogue
`backend/routes/renovation.js` still exposes `GET /api/renovation/catalogue` and project-level estimate (used for the marketplace offer comparison, not the standalone calculator). This is intentional — the marketplace needs it. The standalone `/api/renovation/estimate` (calculator-only) route is gone.

---

## 4. Recommendations

1. **Merge `fixed/bug-2026-12-29` to main** — the competition, calculator removal, and landing cleanup are all complete and tested. This branch has one clean commit on top of main.

2. **Enable the competition**: after merging, create the first monthly competition in admin (`/dashboard/campaigns → Ny konkurranse`), write the rules text, approve, and enable. Send the user the final rules text to approve first (MEMORY.md says rules text is pending).

3. **Vipps**: follow up with Stripe on private preview approval. No code work needed once approved — just toggle `SAFEPAY_VIPPS_ENABLED` in `/dashboard/business-settings`.

4. **Fix P0 bugs before next feature sprint**:
   - Confirm `STRIPE_WEBHOOK_SECRET` live is set (`/api/admin/stripe/webhook-readiness`)
   - Fix `persistConnectAccount` restricted status
   - Resolve fee double-count with product owner (web shows "Du betaler = price + fee", but confirm app shows the same, not fee from both sides)
   - Patch `package-lock.json` for mongoose and fast-xml-parser

5. **Clean layout remaining items**: the DESIGN.md §4 mismatches (button filename casing, `index.css` body background, three toast libraries) are low-risk but should be addressed in a dedicated cleanup PR. Dark mode toggle for web is P2.

6. **Competition rules text**: the user said "I'll send you the text" for Konkurranseregler. That text needs to go into the admin panel's disclaimer field before the campaign can be published (`rulesApproved` gate prevents publish without it).
