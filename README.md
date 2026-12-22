# hvac-backend

API for the HVAC Services Platform (Node.js, NestJS, PostgreSQL). The website is [hvac-app](https://github.com/Ganesh-1907/hvac-app).

```bash
docker compose up -d && cp .env.example .env   # then fill in APP_SECRET
pnpm install && pnpm build
set -a; . ./.env; set +a
pnpm db:migrate && pnpm db:seed
TEST_ACCOUNTS_PASSWORD=choose-a-password pnpm seed:test-accounts
pnpm start
```

Without `SMTP_URL`, emails (including signup codes) are printed in the server log.

- `docs/RUNBOOK.md`: hosting, going live, daily operation, problems
- `docs/SECURITY.md`: risks and protections
- `docs/PLAN.md`: the plan. `docs/TASKS.md`: progress and decisions.
- Checks: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`. Load test against a test server: `node scripts/load.mjs <address> <test password>`.
