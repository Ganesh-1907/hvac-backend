# HVAC Services Platform Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the browser-only `hvac-app` prototype into a working platform: customer website, vendor panel and super admin panel on a real Node.js + PostgreSQL backend, with no prototype data and no localStorage.

**Architecture:** Two repos. `hvac-backend` holds all data, rules, timers, payments and access control behind a REST API. `hvac-app` (existing Next.js app) becomes a pure client: it calls `/api/*`, which Next.js forwards to the backend so login cookies stay first-party. A later Capacitor app calls the same API directly with tokens. Offer and assignment timers run as database-backed jobs, so they work when nobody has a browser open.

**Tech stack:** Node.js 22, TypeScript, NestJS, PostgreSQL 16, Prisma, pg-boss (jobs, no Redis needed), Zod, Jest + Supertest, Razorpay, S3-compatible private storage, SMTP email. Frontend: existing Next.js 16 / React 19, TanStack Query, Recharts, Vitest, Playwright.

**Spec:** `HVAC_Platform_Developer_Brief.pdf` (Developer Brief, Phase 1), called "PRD" below.

---

## 1. Where we are today

| Area | Found in `hvac-app` | What it means |
|---|---|---|
| Data | `lib/seed.ts` creates fake vendors, customers and bookings; `lib/store.tsx` saves everything in localStorage | Remove; replace with the API |
| Login | `components/login-picker.tsx`: pick a role, no password | Replace with real login |
| Payment | A 1.1 second delay, then "paid" | Replace with a real gateway |
| Timers | Run every second inside the browser tab | Move to backend jobs |
| Customer screens | Landing, booking wizard, my bookings, booking detail | Keep the design, connect to the API |
| Vendor and admin screens | **None.** Links to `/vendor`, `/admin`, `/vendor/register`, `/invoice/:id` and `/guide` go nowhere | Must be built |
| Business rules | `lib/actions.ts`, `matching.ts`, `pricing.ts` | Port to the backend with tests |
| Tests | None | Add from task 1 |

### Prototype behaviour we must NOT copy

1. **Extra money is never collected.** An approved higher price, repair or late-reschedule fee raises the total, but nothing charges the customer. A lower price refunds nothing. Fixed in tasks 9 and 10.
2. **Times use the browser's timezone.** The backend must use `Asia/Kolkata` for every slot and report.
3. **Hospitals is open by default.** The PRD recommends launching with Industrial, Offices, Malls, Hotels and Cold storage only.
4. **Suspending a vendor re-offers jobs already in progress** as if work had not begun. These go to an admin instead (task 6).
5. **Catalog prices are placeholders.** They must display as "from" prices until confirmed.

## 2. Global Constraints

- Cities: Hyderabad, Bangalore, Chennai, Coimbatore, Mumbai. Starting city: Hyderabad.
- 8 sectors and 13 services, exactly as in PRD section 5b, stored as one service list with sector tags.
- PRD section 5c services (installations, breakdowns, leak repair, HEPA, audits and so on) are not offered.
- Hospitals exclude operating theatres, ICUs and isolation rooms. Pharma excludes cleanrooms, HEPA and validation work. Show this in the booking flow.
- Every open decision in PRD section 6 is a setting changed by the super admin, never a fixed value in code.
- Every status change is logged: booked, accepted, assigned, reassigned, completed, invoiced.
- Money is stored as whole **paise** (integers). Each price line, GST and commission is rounded to the nearest rupee, matching the prototype. GST is split at the end.
- Times are stored in UTC. Slots, "today" and reports use `Asia/Kolkata`.
- The backend recalculates every price. It never trusts a price sent by the browser.
- A full Aadhaar number is never stored or logged: last 4 digits plus a private uploaded document only.
- No business data, session, token or draft in localStorage or sessionStorage.
- Mobile first: every page works from 360 px wide, touch targets are at least 44 px, and no page scrolls sideways.
- Ready for Capacitor: `hvac-app` must build as a static export (`output: "export"`). So no server-only pages, server actions, middleware or dynamic path segments; detail pages use `?id=`.
- No secrets in Git. Both repos contain `.env.example` with names only. `hvac-app` is a public repo.

### Default settings

| Setting | Default | Source |
|---|---|---|
| `commissionMode` / `commissionRate` | `global` / 12% (also `service`, `vendor`) | Prototype |
| `paymentFlow` | `A` (customer pays platform); `B` = vendor collects | PRD recommends A |
| `acceptWindowMin` | 5 | Prototype |
| `assignmentWindowMin` | 10 | PRD: 5 or 10 |
| `defaultRadiusKm` | 30 (each vendor sets their own) | Prototype |
| `gstPct` | 18 | Prototype |
| `unpaidHoldMin` | 15 | Prototype |
| `freeRescheduleHours` / `rescheduleFee` | 24 / ₹500 | Prototype |
| `freeCancelHours` | 24 | Prototype |
| `lateCancelRefundPct` / `afterAcceptRefundPct` | 50% / 80% | Prototype |
| `commissionOnRepairs` | true | Prototype |
| `ratesConfirmed` | false (shows "from" prices) | PRD 5c |
| `enabledSectors` | industrial, offices, retail, hotels, cold | PRD section 6 |

## 3. Working instructions (apply to EVERY task)

**Mode chosen by the founder: build all tasks in one run, then test once.** Claude works in the cloud, and nothing is cloned to the founder's computer. No approval is needed between tasks.

Work directly on `main` in both repos, with no pull requests until the first release. For each task, Claude must:

- [ ] 1. Read this plan and `docs/TASKS.md`, and continue from the first unticked task.
- [ ] 2. Write the task's listed tests first. Run them and see them fail.
- [ ] 3. Build the feature until those tests pass.
- [ ] 4. Run every check: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`. All must pass. Never skip or delete a failing test to get there.
- [ ] 5. Tick the task in `docs/TASKS.md` with a one-line note.
- [ ] 6. Commit: `git add <changed files> && git commit -m "feat(area): what changed"`
- [ ] 7. **Push to GitHub: `git push origin main`. A task is not done until it is pushed.**
- [ ] 8. After the first push, open one draft pull request per repo. Update it after each task with what changed, test results and new environment variables.
- [ ] 9. Continue to the next task. Stop only for something the founder alone can provide; note it in `docs/TASKS.md` and carry on with tasks that do not need it.

At the end, Claude gives the founder one test checklist (section 6), test logins for all three roles, and a list of anything not tested. The founder tests once, then merges the backend PR first and `hvac-app` second.

**Never push straight to `main`, never commit `.env`, never force-push `main`.**

## 4. Backend structure and data

```
hvac-backend/
  prisma/schema.prisma, migrations/, seed.ts     reference data only
  src/common/      money, time (IST), errors, guards, audit
  src/auth/        accounts, sessions, roles
  src/catalog/     sectors, services, cities, pricing, settings
  src/vendors/     registration, documents, review, profile, employees
  src/bookings/    drafts, bookings, state machine, matching, offers, jobs
  src/payments/    gateway, ledger, refunds, invoices, commission
  src/feedback/  src/notifications/  src/analytics/
  test/            API tests on a real PostgreSQL database
  docs/PLAN.md, docs/TASKS.md
```

| Group | Tables |
|---|---|
| Access | `users`, `sessions`, `auth_tokens` (signup OTP, reset password, app refresh) |
| Catalog | `sectors`, `services`, `service_sectors`, `cities`, `localities`, `settings` |
| Customers | `customers` (company, sector, GSTIN, address, contact) |
| Vendors | `vendors`, `vendor_sectors`, `vendor_services`, `vendor_documents`, `vendor_reviews`, `employees` |
| Bookings | `booking_drafts`, `bookings`, `booking_items`, `price_lines`, `booking_offers`, `price_adjustments`, `repair_quotes`, `job_completions`, `job_photos` |
| Money | `payments`, `refunds`, `webhook_events`, `invoices`, `invoice_counters`, `settlements` |
| Other | `feedback`, `notifications`, `activity_log` |

Rules the database itself enforces: unique email; one feedback and one invoice per booking; unique gateway event ID; one technician per date and slot among active jobs (partial unique index).

### Booking statuses

`unpaid → new → offered → accepted → assigned → on_the_way → in_progress → completed → invoiced`

Side paths: `unpaid → expired`; `offered` or `accepted → offered` (next vendor); no vendor left `→ awaiting_vendor`; first-visit change `→ price_pending → in_progress`; allowed stages `→ cancelled`. `src/bookings/state-machine.ts` is the only place a status may change. It also writes the `activity_log` row in the same transaction.

## 5. Task plan

| Phase | Tasks | Result |
|---|---|---|
| A. Foundation | 1–4 | Backend runs, with login, catalog and settings |
| B. Vendors and bookings | 5–8 | Vendor approval, booking, automatic matching, job flow |
| C. Money | 9–11 | Real payments, refunds, invoices, commission |
| D. Feedback and reports | 12–13 | Notifications, ratings, analytics |
| E. Frontend | 14–20A | All three panels on real data, guided tour, prototype code gone |
| F. Launch | 21–22 | Full testing, security, deployment |

---

### Task 1: Backend project setup

**Repo:** `hvac-backend` · **Create:** `src/main.ts`, `src/app.module.ts`, `src/common/{money,time,errors,env}.ts`, `prisma/schema.prisma`, `docker-compose.yml`, `.env.example`, `.github/workflows/ci.yml`, `docs/PLAN.md`, `docs/TASKS.md`, `CLAUDE.md` (section 3 of this plan)

**Produces:** `roundToRupee(paise: number): number`; `slotStart(date: string, slot: 0|1|2): Date` (8 AM, 11 AM, 2 PM IST); `istDate(at: Date): string`; `fyLabel(at: Date): string`; `Clock.now(): Date` (replaceable in tests); error shape `{ code, message, fields? }`.

- [ ] Tests: `GET /api/health` returns 200 with `{ status: "ok", db: "up" }`, and 503 when the database is down
- [ ] Tests: `slotStart("2027-01-10", 0)` is `2027-01-10T02:30:00.000Z` even with `TZ=America/New_York`
- [ ] Tests: `fyLabel` gives `26-27` for 31 Mar 2027 IST and `27-28` for 1 Apr 2027 IST
- [ ] Tests: the app refuses to start when `DATABASE_URL` is missing and names it
- [ ] CI runs lint, typecheck, tests (with a PostgreSQL service) and build on every PR
- [ ] Follow section 3; commit and push

### Task 2: Login, sessions and roles

**Files:** `src/auth/*`, `src/common/guards.ts`, `prisma/create-admin.ts`

**Produces:** `@Roles('customer'|'vendor'|'admin')`; `CurrentUser { userId, role, customerId?, vendorId? }`

**API:** `POST /auth/register/customer`, `/auth/register/vendor`, `/auth/login`, `/auth/logout`, `/auth/verify-otp`, `/auth/resend-otp`, `/auth/token/refresh`, `/auth/forgot-password`, `/auth/reset-password`; `GET /auth/me`, `PATCH /auth/me/tours`

**Rules:** Signup is email + password, then a 6-digit OTP sent to that email. The account cannot sign in until the OTP is verified. OTPs are stored hashed, last 10 minutes, allow 5 tries, and can be resent after 60 seconds, up to 5 times an hour. Later logins need only email and password. Mobile app clients get a 15-minute access token and a rotating refresh token, kept in the phone's secure storage. Argon2id password hashes; minimum 10 characters. Random session token in an httpOnly, Secure, SameSite=Lax cookie; only its hash is stored. Changes require a matching `Origin`. 5 failed logins per account and IP in 15 minutes blocks further tries. The first admin is made by a command, never by public signup.

- [ ] Tests: login before OTP verification is refused; a wrong, expired, reused or 6th-try OTP is refused; resending cancels the old OTP
- [ ] Tests: a reused refresh token is refused and signs out that app session
- [ ] Tests: register → verify OTP → login → `/auth/me` → logout; the old cookie then returns 401
- [ ] Tests: a customer calling an admin or vendor route gets 403; signed out gets 401
- [ ] Tests: registering with `role: "admin"` cannot create an admin
- [ ] Tests: forgot-password gives the same response for known and unknown emails; a reset link works once, expires in 30 minutes and ends other sessions
- [ ] Tests: the 6th failed login returns 429; a POST from another origin is refused
- [ ] Follow section 3; commit and push

### Task 3: Catalog, cities and settings

**Files:** `src/catalog/{sectors,services,cities,settings}.*`, `prisma/seed.ts`

**Seed:** 8 sectors, 13 services, 5 cities with localities and default settings, from `hvac-app/lib/config.ts`. **No fake vendors, customers or bookings.** Re-running the seed must not overwrite admin changes.

**API:** public `GET /sectors`, `/sectors/:id/services`, `/cities`, `/settings/public`; admin `POST/PATCH /admin/services`, `PATCH /admin/sectors/:id`, `POST/PATCH /admin/cities`, `GET/PATCH /admin/settings`

**Produces:** `SettingsService.get(): Promise<Settings>` using the names in section 2

- [ ] Tests: a table test covers every cell of the PRD 5b grid (13 services × 8 sectors)
- [ ] Tests: inactive services are hidden from customers; a service used by a booking can be deactivated but not deleted
- [ ] Tests: settings reject commission above 100, a negative fee and an unknown payment flow
- [ ] Tests: each setting change logs who, old value and new value; public settings never expose commission rates
- [ ] Follow section 3; commit and push

### Task 4: Price calculation

**Files:** `src/catalog/pricing.ts`

**Produces:** `priceItems(input: { sectorId, items, services, settings }): Price`, where `Price = { lines, base, gst, total }`; `commissionFor(booking, settings): { pct, amount }`. API: `POST /pricing/quote`

**Rules:** rate = service price × sector factor (industrial and offices 1; retail and hotels 1.05; cold 1.1; hospitals and pharma 1.15; data centres 1.2) × size factor (Small 1, Medium 1.4, Large 1.9). AMC charges its per-equipment rate for each counted item. Move the factors into the database so admins can edit them.

- [ ] Tests: 2 Medium AHUs in retail: rate ₹6,174, base ₹12,348, GST ₹2,223, total ₹14,571
- [ ] Tests: AMC for industrial with 5 FCU and 3 AHU returns 400 because FCU is not offered there; 5 split and 3 AHU gives base ₹5,760
- [ ] Tests: quantity 0, negative, decimal or above 100,000 is refused; so is a missing size where sizes exist
- [ ] Tests: commission on base ₹10,000 at 12% is ₹1,200 in global mode; service and vendor rates override it in their modes and fall back when unset
- [ ] Follow section 3; commit and push

### Task 5: Vendor registration, documents and approval

**Files:** `src/vendors/{registration,documents,review,profile,employees}.*`, `src/common/storage.ts`

**API:** vendor `PUT /vendor/application`, `POST /vendor/application/submit`, `POST /vendor/documents`, `GET/PATCH /vendor/profile`, `GET/POST/PATCH /vendor/employees`; admin `GET /admin/vendors`, `GET /admin/vendors/:id`, `PATCH /admin/vendors/:id/checklist`, `POST /admin/vendors/:id/{approve,reject,request-info}`, `GET /admin/vendor-documents/:id/url`

**Rules:** Required: GSTIN, Aadhaar last 4 and document, business email, mobile, location, sectors, services, radius. Documents: PDF, JPG or PNG, up to 10 MB, checked by content and not only by name, in a private bucket. Admin links last 5 minutes and every view is logged. Approval needs all 5 checks: GST format, Aadhaar identity, business address, documents, service capability. On approval, the contact person becomes the first technician.

- [ ] Tests: submit → reject with reason → resubmit → approve; a rejection without a reason is refused
- [ ] Tests: approval with 4 of 5 checks is refused
- [ ] Tests: a pending, rejected or suspended vendor cannot read or receive orders
- [ ] Tests: vendor A cannot see vendor B's documents or technicians; a renamed `.exe` is refused
- [ ] Tests: sending a 12-digit Aadhaar number is refused, and it appears in no log or database row
- [ ] Follow section 3; commit and push

### Task 6: Bookings and vendor matching

**Files:** `src/bookings/{drafts,bookings,state-machine,matching,offers}.*`

**Produces:** `transition(tx, bookingId, to, actor, note?)`; `rankVendors(booking): RankedVendor[]`; `offerNext(tx, bookingId)`; `confirmBooking(tx, bookingId)` (called by task 9)

**API:** customer `GET/PUT/DELETE /booking-drafts/current`, `POST /availability`, `POST /bookings`, `GET /bookings`, `GET /bookings/:id`; admin `GET /admin/bookings`, `GET /admin/bookings/:id/candidates`, `POST /admin/bookings/:id/reassign`, `POST /admin/vendors/:id/{suspend,reactivate}`

**Rules:** A vendor qualifies if approved, active, covering the sector and every service, within its radius, not already offered, and with a free technician in the slot. Rank by distance (rounded km), rating, acceptance rate, then jobs completed. Booking numbers look like `HV-00001`. With no vendor left: `awaiting_vendor`, and tell the customer and admin. Suspending a vendor re-offers jobs not yet started; jobs in progress are flagged for an admin.

- [ ] Tests: each qualifying rule has a test where failing only that rule excludes the vendor
- [ ] Tests: four tests, one per ranking level, with every higher level tied
- [ ] Tests: a disabled sector, past slot, or the same service in the same slot for the same customer is refused
- [ ] Tests: a tampered price from the browser is ignored
- [ ] Tests: customer A opening customer B's booking gets 404
- [ ] Tests: every status pair not in the state machine is refused, and every allowed change adds one log row
- [ ] Tests: suspending a vendor re-offers its `assigned` job and leaves its `in_progress` job in place with an admin alert
- [ ] Follow section 3; commit and push

### Task 7: Accept, reject, assign and automatic reassignment

**Files:** `src/bookings/{offers,assignment}.service.ts`, `src/jobs/{worker,expire-offer,expire-assignment,expire-unpaid}.ts`

**API:** vendor `GET /vendor/orders`, `POST /vendor/orders/:id/{accept,reject,assign}`, `GET /vendor/calendar`

**Rules:** Accept within `acceptWindowMin`, then assign within `assignmentWindowMin`. A missed window moves the booking to the next vendor. Rejecting costs 1 point of acceptance rate and expiry costs 2, never below 30. Jobs are saved in PostgreSQL and lock the booking row. Deadlines are fixed when the offer or acceptance is made, so later setting changes do not affect them. Each vendor offer has its own ID, so an old timer cannot expire a newer offer.

- [ ] Tests: reject → next vendor offered; accept without assigning for 10 minutes → next vendor offered
- [ ] Tests: assigned at 9:59 stays; the timer then does nothing
- [ ] Tests: accept and expiry at the same moment give exactly one winner (run 50 times)
- [ ] Tests: two assignments of one technician to the same slot at once: one succeeds, one gets 409
- [ ] Tests: a restart during the window still expires the offer on time
- [ ] Tests: an unpaid booking expires after 15 minutes; deactivating a technician returns the job to `accepted` with a new window
- [ ] Follow section 3; commit and push

### Task 8: Job progress and first-visit price changes

**Files:** `src/bookings/{jobs,adjustments,repairs,completion}.*`

**API:** vendor `POST /vendor/orders/:id/{on-the-way,start,adjustment,repair,photos,complete}`; customer `POST /bookings/:id/{adjustment,repair}/respond`

**Rules:** Work cannot start or finish while a price change is waiting. If the customer rejects it, the original scope continues or the customer may cancel. Repairs are agreed separately and need approval. Completion needs the 5-item checklist; notes and photos are optional.

- [ ] Tests: propose → `price_pending`; start and complete are refused until the customer answers
- [ ] Tests: approve updates the price; reject keeps it and allows cancelling
- [ ] Tests: a second proposal is refused while one is pending or approved
- [ ] Tests: completing with a pending repair or incomplete checklist is refused
- [ ] Tests: another vendor cannot act on the job; pressing complete twice completes once
- [ ] Follow section 3; commit and push

### Task 9: Payments

**Files:** `src/payments/{gateway,razorpay,ledger,webhook}.ts`

**Produces:** `PaymentGateway { createOrder, verify, refund }`, so tests use a fake gateway and the provider can change; `amountDue(bookingId): Promise<number>` = total − paid + refunded

**API:** `POST /bookings/:id/payments`, `POST /payments/verify`, `POST /payments/webhook`

**Rules:** Option A confirms the booking only after a verified payment for the exact amount. Option B confirms at once and records payment at completion. An approved price increase, repair or late fee creates a balance payment; adjusted work starts once it is paid. An approved decrease creates a refund.

- [ ] Tests: a valid webhook confirms the booking and starts matching; a wrong signature or amount does not
- [ ] Tests: the same webhook 5 times creates one payment and one offer
- [ ] Tests: a payment arriving after the booking expired is refunded automatically, with an admin alert
- [ ] Tests: raising ₹11,800 to ₹14,160 leaves ₹2,360 due and blocks start until paid; lowering it refunds the difference
- [ ] Tests: a failed payment keeps the booking `unpaid` and allows a retry; Option B needs no gateway
- [ ] Follow section 3; commit and push

### Task 10: Cancellation, rescheduling and refunds

**Files:** `src/bookings/{cancel,reschedule}.*`, `src/payments/refunds.ts`

**API:** `GET /bookings/:id/cancel-preview`, `POST /bookings/:id/cancel`, `GET /bookings/:id/reschedule-preview`, `POST /bookings/:id/reschedule`, `POST /admin/bookings/:id/cancel`

| Situation | Refund |
|---|---|
| No vendor available, or cancelled by admin | 100% |
| Vendor accepted, 24h or more before the slot | 80% |
| Vendor accepted, under 24h | 50% (the lower of the two) |
| Not accepted, 24h or more | 100% |
| Not accepted, under 24h | 50% |
| Customer rejected the first-visit price | At least 80% |

**Rules:** Percentages come from settings and apply to the amount actually paid. Rescheduling is free 24h or more ahead, otherwise ₹500 plus GST. Keep the vendor if the technician is free, otherwise match again.

- [ ] Tests: one test per table row, plus exactly 24h (counts as free)
- [ ] Tests: the preview equals the actual refund; cancelling twice refunds once
- [ ] Tests: a gateway refund failure is retried and shown to the admin, never marked as refunded
- [ ] Tests: a late reschedule adds ₹590 due; a busy technician causes a new match
- [ ] Tests: completed and invoiced bookings cannot be cancelled
- [ ] Follow section 3; commit and push

### Task 11: GST invoices, commission and settlement

**Files:** `src/payments/{invoices,invoice-pdf,commission,settlements}.*`

**API:** `GET /bookings/:id/invoice.pdf`; `GET /vendor/commission`, `GET /vendor/invoices`; `GET /admin/commission`, `POST /admin/settlements`

**Rules:** Completion creates the invoice and stores the commission rate used, so later changes never alter old invoices. Numbers run `HVAC/26-27/0001` without gaps, per financial year. CGST + SGST within a state, IGST across states. Option A: the platform owes the vendor base − commission. Option B: the vendor owes the platform the commission. Settlements record the amount, date and bank reference; actual bank transfers are manual in Phase 1.

- [ ] Tests: 20 completions at once give 20 unique numbers in sequence; a rolled-back completion leaves no gap
- [ ] Tests: base ₹10,000 at 12% gives commission ₹1,200 and payout ₹8,800 under Option A, or ₹1,200 owed to us under Option B
- [ ] Tests: changing the commission rate does not alter an issued invoice
- [ ] Tests: same state shows 9% + 9%; different state shows 18% IGST; both add up to the total
- [ ] Tests: only that customer, that vendor and admins can download the PDF; an invoice cannot be settled twice
- [ ] Follow section 3; commit and push

**Before real invoices are issued:** a chartered accountant must confirm the invoice format, who is the legal supplier (platform or vendor) and the tax treatment of commission and payouts.

### Task 12: Notifications and feedback

**Files:** `src/notifications/*`, `src/feedback/*`

**API:** `GET /notifications`, `POST /notifications/read`; `POST /bookings/:id/feedback`; `GET /vendor/feedback`; `GET /admin/feedback`, `PATCH /admin/feedback/:id`

**Rules:** In-app and email messages for booking confirmed, new offer, accepted, assigned, on the way, price approval needed, repair quote, reassigned, no vendor found, completed, cancelled, refunded, and vendor approved or rejected. Emails go through the job queue. The app checks for new notifications every 15 seconds. SMS and WhatsApp are later additions.

- [ ] Tests: each event creates one notification for the right person; an email outage does not block the booking
- [ ] Tests: ratings 1–5 only, after completion only, once per booking
- [ ] Tests: a new rating updates the vendor average and changes ranking; hiding it recalculates
- [ ] Tests: a user cannot read or mark another user's notifications
- [ ] Follow section 3; commit and push

### Task 13: Reports and analytics

**Files:** `src/analytics/{vendor,admin}.*`

**API:** `GET /vendor/analytics?period=week|month`; `GET /admin/analytics/{overview,vendor-network,ranking,customers,turnover}`, `GET /admin/activity-log`; CSV export on tables

**Must cover:** bookings and revenue per day, week and month; vendors listed and active per city; commission per vendor; vendor ranking by location and number of services; number of companies ordering and bookings per company; daily turnover showing bookings, commission and actual amount together; performance for one vendor.

- [ ] Tests: a fixed set of 12 bookings across 2 cities and 3 vendors matches hand-calculated totals on every report
- [ ] Tests: a booking at 11:45 PM IST counts on that IST day, not the next
- [ ] Tests: cancelled and refunded amounts are excluded from revenue; an empty range returns zeros
- [ ] Tests: a vendor sees only its own numbers; CSV cells starting with `=`, `+`, `-` or `@` are escaped
- [ ] Follow section 3; commit and push

---

### Task 14: Frontend API connection and real login

**Repo:** `hvac-app` · **Create:** `lib/api/{client,types,queries}.ts`, `components/toaster.tsx`, `app/{register,verify-otp,forgot-password,reset-password}/page.tsx` · **Modify:** `next.config.mjs` (forward `/api/*`), `components/{providers,shell}.tsx`, `app/login/page.tsx`

**Capacitor preparation:** the API base address comes from configuration; login storage sits behind one `AuthTransport` interface (cookie on web, secure storage in the app). Move `app/(customer)/my-bookings/[id]` to `/my-bookings/detail?id=`. Set `output: "export"` for the app build only, because `/api` forwarding needs the web build.

**Produces:** `api<T>(path, init?): Promise<T>`; `useSession()`; `useToast()`; `RoleGuard` backed by `/auth/me`. The backend publishes an OpenAPI file and frontend types are generated from it.

- [ ] Tests: signup with OTP entry, paste and resend countdown; `pnpm build:app` produces a static export
- [ ] Tests: login, logout and wrong-role redirect; an expired session returns to login and then back to the same page
- [ ] Tests: `next=https://evil.example` does not redirect off the site
- [ ] Tests: when the backend is down, users see an error with Retry, not a blank page
- [ ] Follow section 3; commit and push

### Task 15: Customer booking flow on real data

**Modify:** `components/{landing,booking-wizard}.tsx`

**Rules:** Sectors, services, prices and availability come from the API. A signed-in user's draft is saved in the database. A guest's draft stays in memory only and is lost on refresh; ask guests to sign in to save it. The Razorpay checkout replaces the fake delay.

- [ ] Tests (Playwright): sector → service → site and slot → contact → pay → confirmation
- [ ] Tests: a draft begun on a phone continues on a laptop; a guest's draft survives login during the flow
- [ ] Tests: closing the payment window keeps the unpaid booking with "Pay now"; double-tapping Pay makes one booking
- [ ] Tests: hospital and pharma exclusions are shown; closed sectors say "Coming soon"; prices say "from" until confirmed
- [ ] Follow section 3; commit and push

### Task 16: Customer bookings, tracking, invoice and feedback

**Modify:** `components/customer-{bookings,booking-detail}.tsx` · **Create:** `app/(customer)/profile/page.tsx`

- [ ] Tests: status updates without a refresh; approve and reject a price change; pay a balance
- [ ] Tests: cancel and reschedule show the exact refund or fee before confirming
- [ ] Tests: the invoice PDF downloads; feedback can be sent once
- [ ] Replace links to `/invoice/:id` with the PDF; remove the `/guide` link
- [ ] Follow section 3; commit and push

### Task 17: Vendor registration and panel

**Create:** `app/vendor/{register,application,orders,calendar,history,commission,analytics,employees,profile}/page.tsx`, `app/vendor/page.tsx`, `components/vendor/*`

- [ ] Tests: register, upload documents, see pending, rejected with reason, resubmit, approved
- [ ] Tests: accept and assign with a live countdown taken from the server deadline; an expired offer disappears
- [ ] Tests: the calendar shows counts by date and slot, and the work in each; history shows invoices
- [ ] Tests: commission per booking; weekly and monthly charts with the full data table
- [ ] Tests: every page works at 360 px wide, with tables shown as cards
- [ ] Follow section 3; commit and push

### Task 18: Super admin operations

**Create:** `app/admin/{vendor-requests,vendors,bookings,services,settings,feedback,activity}/page.tsx`, `components/admin/*`

- [ ] Tests: review documents, complete the checklist, approve, reject, request information, suspend
- [ ] Tests: bookings with filters, ranked candidates with reasons, manual reassignment, cancellation
- [ ] Tests: edit a service, its sectors and price, and see it on the customer site
- [ ] Tests: change every setting in section 2; existing bookings keep their agreed price
- [ ] Follow section 3; commit and push

### Task 19: Super admin reports

**Create:** `app/admin/page.tsx`, `app/admin/{analytics,network,ranking,customers,commission,turnover}/page.tsx`

- [ ] Tests: every PRD section 4 report is present and matches the API totals
- [ ] Tests: day, week and month switch; city filter; CSV export; mark a settlement as paid
- [ ] Follow section 3; commit and push

### Task 20: Remove all prototype code and browser storage

**Delete:** `lib/{seed,store,actions,matching}.ts(x)`, `components/login-picker.tsx`, and the server copy of rules in `lib/pricing.ts` · **Modify:** `components/providers.tsx` (Demo tools), `lib/config.ts` (storage keys, sectors, services, cities), `lib/types.ts` (fast-forward and payment-failure fields), `components/shell.tsx` and `app/layout.tsx` (theme moves to a cookie; "Prototype" wording removed)

Demo-only actions go with them: fast-forward, simulated payment failure, random bookings, and JSON import, export and reset.

- [ ] Test in CI: this finds nothing, and the build fails if it ever does:

```bash
! grep -rniE "localStorage|sessionStorage|indexedDB|createSeed|DemoStore|DemoTools|prototype|demo" app components lib
```

- [ ] Test (Playwright): after a full booking, `localStorage.length` and `sessionStorage.length` are both 0
- [ ] Old visitors: on first load, delete the leftover `hvac_platform_*` keys through a small script outside the folders above (`public/cleanup.js`); remove it after 90 days
- [ ] Follow section 3; commit and push

### Task 20A: First-time guided tour and help

**Create:** `components/tour/{tour,steps,help-button}.tsx`, `app/help/page.tsx`

**Rules:** On first sign-in, each role gets a short guided tour that highlights a real button, says what it does and what happens next. Next, Back and **Skip** are always visible. Finished or skipped is saved to the user's account, so it does not return on another device. A "?" button on every page restarts the tour. `/help` shows a visual map of all screens and the steps from booking to completion.

| Role | Tour stops |
|---|---|
| Visitor / customer | Choose sector → book a service → price summary → my bookings → track status → approve price changes → invoice and feedback |
| Vendor, not approved | Application form → documents → approval status |
| Vendor, approved | Orders → accept or reject → assign technician and timer → calendar → technicians → commission → analytics |
| Super admin | Vendor requests → bookings → manual reassignment → services and prices → settings → reports → turnover |

- [ ] Tests: the tour appears once per role; Skip hides it on every device; "?" brings it back
- [ ] Tests: a missing target is passed over and never blocks the page
- [ ] Tests: at 360 px the highlighted button and tour card are both visible; keyboard and screen reader work
- [ ] Follow section 3; commit and push

### Task 21: Full end-to-end testing and security

**Create:** `hvac-app/e2e/*`, `hvac-backend/docs/SECURITY.md`

- [ ] Automate the acceptance tests in section 6 against the real backend and Razorpay test mode
- [ ] Access test: every API route is listed with its allowed roles, and a new route without an entry fails CI
- [ ] Load test: 50 users booking at once; 95% of responses under 500 ms; no double assignment
- [ ] Security: headers, rate limits, dependency audit, no personal data in logs, private files unreachable without a signed link
- [ ] Accessibility: keyboard use, labels and contrast on all three panels
- [ ] Follow section 3; commit and push

### Task 22: Deployment and Hyderabad pilot

**Create:** `hvac-backend/{Dockerfile,docs/RUNBOOK.md}`

- [ ] Separate staging and production databases, storage and gateway keys
- [ ] Migrations run before each release; restoring a backup is tested once and timed
- [ ] Error tracking and alerts for failed payments, failed refunds, stopped jobs and `awaiting_vendor`
- [ ] Complete one real low-value booking, invoice and refund in production
- [ ] Confirm rate card, terms, privacy policy and CA sign-off, then onboard 20–30 verified vendors
- [ ] Follow section 3; commit and push

## 6. Acceptance test plan

| # | Scenario | Expected result |
|---|---|---|
| 1 | Customer books, pays, vendor accepts, assigns and completes | Invoice, correct commission, feedback allowed |
| 2 | First vendor rejects | Second-ranked vendor gets the order |
| 3 | Vendor accepts but does not assign in 10 minutes | Moves to the next vendor automatically |
| 4 | Every vendor rejects | `awaiting_vendor`; customer can reschedule or get a full refund |
| 5 | Vendor proposes a higher price; customer approves | Balance paid before work starts |
| 6 | Customer rejects the new price and cancels | Correct refund |
| 7 | Payment fails, then is retried | One booking and one charge |
| 8 | Vendor rejected, then resubmits | Orders appear only after approval |
| 9 | Admin changes commission from 12% to 15% | New bookings use 15%; old invoices stay at 12% |
| 10 | Admin switches to payment Option B | Vendor collects; commission shows as owed to us |
| 11 | Customer, vendor and admin try each other's pages and API | All refused |
| 12 | Log in on a second device | Same bookings and draft appear |
| 13 | Backend restarts during an assignment window | Reassignment still happens on time |
| 14 | Admin opens the turnover report after 1–10 | Matches invoices, refunds and commission |
| 15 | New user signs up with OTP, then skips the tour | Tour stays hidden, and "?" reopens it |
| 16 | All three panels at 360, 390, 768 and 1280 px | No sideways scrolling; every action reachable |

**Test layers:** unit tests for prices, ranking and refunds; API tests on real PostgreSQL for every route; Playwright for the scenarios above on phone and desktop sizes; manual check on a real Android phone and iPhone before launch.

## Review Focus

- **Actions at the same moment** (accept as the timer expires, or double taps): exactly one result. Tasks 7, 8, 15.
- **Payment arrives late or twice:** no lost money, no double booking. Task 9.
- **Changing an ID in the URL to see someone else's data:** always refused. Tasks 5, 6, 8, 11, 12.
- **Bookings around midnight or from another timezone:** always IST. Tasks 1, 13.
- **Admin changes a price or rate while bookings are live:** existing bookings keep what was agreed. Tasks 7, 11, 18.

## 7. PRD coverage

| PRD section | Tasks |
|---|---|
| 1 Multi-city, commission model | 3, 4, 11 |
| 2 Customer website | 4, 6, 8, 9, 10, 11, 12, 14–16 |
| 3 Vendor onboarding | 2, 5, 17 |
| 3 Vendor panel | 7, 8, 11, 13, 17 |
| 4 Super admin panel | 3, 5, 6, 11, 12, 13, 18, 19 |
| 4 Matching and ranking | 6, 7, 12 |
| 5 Service catalog | 3, 4, 18 |
| 6 Open decisions as settings | 3, 18 |
| 7 Pilot | 22 |
| 8 Workflows and status log | 5, 6, 7 |

**Not in this plan (Phase 2):** inspectors and quotes, breakdown call-outs, the Capacitor app itself (this plan only prepares for it), automatic bank payouts, SMS and WhatsApp.

## 8. Needed from the founder

| Needed | Before | If not decided |
|---|---|---|
| Create `hvac-backend` on GitHub and give Claude push access to both repos | Task 1 | Cannot start |
| Razorpay **test** keys, entered in a secure form and never in chat or GitHub | Task 9 | Fake gateway in tests; real checkout marked untested |
| Email (SMTP) account and storage bucket | Tasks 2, 5 (live use) | Local test versions |
| Real rate card | Launch | "From" prices |
| Commission, payment flow, refund rules | Launch | Defaults in section 2 |
| Legal supplier and GST format, confirmed by a CA | Real invoices | Test invoices only |
| Platform name, domain, terms, privacy policy, hosting | Task 22 | Working title |
