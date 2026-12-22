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
