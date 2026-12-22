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
- [ ] 14 Frontend API and login
- [ ] 15 Customer booking
- [ ] 16 Customer tracking
- [ ] 17 Vendor panel
- [ ] 18 Admin operations
- [ ] 19 Admin reports
- [ ] 20 Remove prototype code
- [ ] 20A Guided tour
- [ ] 21 End-to-end and security
- [ ] 22 Deployment
