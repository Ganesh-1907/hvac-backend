# Progress

Plan: `docs/PLAN.md`. Tick a task only when its tests pass and it is pushed.

## Decisions made while building
- **Drizzle instead of Prisma.** The code needs row locks and partial unique indexes, which Drizzle supports directly.
- **Database polling instead of pg-boss.** Deadlines are stored on the booking row and a worker checks them every few seconds. A restart loses nothing.
- **Password reset uses an emailed 6-digit code**, not a link, so it also works inside the future mobile app.
- **Vitest instead of Jest**, because the project uses native ES modules.
- **Commission rate is fixed when a vendor accepts**, so later changes affect new work only.

## Tasks
- [x] 1 Project setup
- [x] 2 Login, OTP, sessions, roles
- [x] 3 Catalog, cities, settings
- [x] 4 Price calculation
- [ ] 5 Vendor registration and approval
- [ ] 6 Bookings and matching
- [ ] 7 Accept, assign, reassignment
- [ ] 8 Job progress and price changes
- [ ] 9 Payments
- [ ] 10 Cancel, reschedule, refunds
- [ ] 11 Invoices, commission, settlement
- [ ] 12 Notifications and feedback
- [ ] 13 Reports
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
