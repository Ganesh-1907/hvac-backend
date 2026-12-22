# Working rules
- Follow `docs/PLAN.md` section 3. Progress and decisions live in `docs/TASKS.md`.
- Work on `build/phase-1`. Run `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, then commit and push after every task.
- Never push to `main`, commit `.env`, or skip a failing test.
- Every route needs `@Public()` or `@Roles(...)`. Money is whole paise. Use `Clock.now()`, never `new Date()`, in services.
- Booking status changes only through `src/bookings/state-machine.ts`.
