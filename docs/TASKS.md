# Progress

Plan: `docs/PLAN.md`. Tick a task only when its tests pass and it is pushed.

## Decisions made while building
- **Drizzle instead of Prisma.** The code needs row locks and partial unique indexes, which Drizzle supports directly.
- **Database polling instead of pg-boss.** Deadlines are stored on the booking row and a worker checks them every few seconds. A restart loses nothing.
- **Password reset uses an emailed 6-digit code**, not a link, so it also works inside the future mobile app.
- **Vitest instead of Jest**, because the project uses native ES modules.
- **Commission rate is fixed when a vendor accepts**, so later changes affect new work only.
- **Balance after a higher price**: the job waits until the customer pays the difference, then starts. A lower price is refunded.
- **Customer may cancel while a price change is waiting**, with at least the after-accept refund (80%).
- **Pay-after-service (option B)**: the vendor collects the money, so the vendor owes the platform the commission.
- **Suspending a vendor** moves jobs that have not started. Jobs in progress are flagged for the admin to decide.
- **Late or duplicate payments** are refunded automatically and the admin is told.
- **Invoice supplier is the vendor.** Same state as the site: CGST + SGST, otherwise IGST. **A CA must confirm this before launch.**
- **A vendor sees the customer's phone and address only after accepting.**
- **Booking value in reports** counts confirmed bookings by creation day (IST). Actual amount counts invoices by invoice day.

- **The answer to a price change moves the job to "in progress"**, because the vendor is already on site.
- **Charts show one measure each**, with a table beside them, instead of mixed charts.
- **The vendor's contact person becomes the first technician** on approval, so orders can start at once.
- **`/help` replaces the prototype guide**, and the vendor sign-up page is now `/signup?role=vendor`.

### Decisions from the final review
- **Late move, then cancel:** after moving a booking less than 24 hours before its slot, the late-cancel refund (50%) stays, even if no vendor is free for the new slot. The reschedule fee is not refunded. An admin can still cancel with a full refund.
- **A booking keeps the cancel and reschedule rules from the day it was made**, and the "commission on repairs" rule from the day the vendor accepted.
- **"By service" commission** is one rate per job: each service's rate weighted by its price, to two decimals.
- **Vendors can withdraw a quote** that is unanswered, or approved but not paid. This gives the customer no extra right to cancel.
- **Prices can be changed only after "On the way" or "Start work"**, so a change cannot remove the right to cancel days ahead.
- **A price change belongs to the vendor who sent it.** After a reassignment the next vendor can send their own.
- **Booking, cancel and reschedule send the amount shown on screen.** If it changed, nothing happens and the person is asked again.
- **The emailed code also needs the signup password**, so nobody else can slip their password into an unfinished signup.
- **Job photo links stay the same for 5 minutes** and last up to 10. Vendor documents keep the strict 5 minutes.

- **"On the way" and "Start work" open 24 hours before the visit**, so a vendor cannot end the customer's right to move or cancel days ahead.
- **A login try is counted before it is checked.** Correct logins are uncounted, and refused tries do not extend the lock.
- **Suspended vendors are fully read-only**, including technicians and job photos.
- **New vendors start with the "Suggested vendor radius"** from Settings. Existing vendors keep theirs.

### Added in the full check of 23 December 2026
- **The customer is told when a vendor who had accepted is replaced**, in every case and not only after a suspension. A vendor they never heard of is replaced silently.
- **A booking is never offered after its visit time.** It goes to "awaiting vendor", where the customer can move it or get the full refund.
- **A failed card payment is written in the booking history.** The booking stays unpaid and can be paid again.
- **The overview warns about emails that failed and timers that are late.** `/api/health` still checks only the API and the database.
- **A price change can be sent again only if the customer refused it or the vendor withdrew it.**
- **Payouts have a history**, and cannot be dated in the future.
- **Types are kept by hand in `hvac-app/lib/types.ts`** instead of generated from an OpenAPI file (Task 14). The browser tests run both projects together, so a mismatch on a tested path fails there.

## Tasks
- [x] 1 Project setup
- [x] 2 Login, OTP, sessions, roles
- [x] 3 Catalog, cities, settings
- [x] 4 Price calculation
- [x] 5 Vendor registration and approval
- [x] 6 Bookings and matching
- [x] 7 Accept, assign, reassignment
- [x] 8 Job progress and price changes
- [x] 9 Payments
- [x] 10 Cancel, reschedule, refunds
- [x] 11 Invoices, commission, settlement
- [x] 12 Notifications and feedback
- [x] 13 Reports
- [x] 14 Frontend API and login
- [x] 15 Customer booking
- [x] 16 Customer tracking
- [x] 17 Vendor panel
- [x] 18 Admin operations
- [x] 19 Admin reports
- [x] 20 Remove prototype code
- [x] 20A Guided tour
- [x] 21 End-to-end and security
- [x] 22 Deployment

**Waiting on the founder:** Razorpay test keys, email account, hosting accounts, final rate card, CA check of invoices. Real Razorpay, real email, S3 storage, the Docker image and real phones are not tested yet.

## Sectors added by admins (23 December 2026)
- Admins add and edit sectors (name, picture, price multiplier, description) in Services and cities > Sectors. `POST /admin/sectors` is new.
- The sectors, services and cities in `reference-data.ts` are now only sample data for new databases and tests. The live server skips them while `/var/www/hvac/shared/no-sample-data` exists.

## Phone app, dropdowns and refund messages (23 December 2026)
- The Android app lives in `hvac-app/android` (Capacitor 9, app id `in.buildyourvision.hvac`). Logins are kept in secure storage, and payments use the native Razorpay screen. There are no push notifications yet.
- The cancel preview also returns `received` and `feeKept`, so the customer sees how the refund was worked out. The rules did not change.
- When no vendor is free, the page promises a full refund only if one will be paid. A booking that was moved late keeps its lower refund.
