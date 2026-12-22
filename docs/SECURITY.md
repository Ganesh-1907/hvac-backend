# Security

| Risk | What protects against it | Checked by |
|---|---|---|
| Someone calls a route meant for another role | Every route states who may use it. Unmarked routes are refused. | `test/access.test.ts` lists all 101 routes and calls each one as the wrong role |
| Someone changes an ID to see another person's data | Every lookup also filters by the signed-in customer or vendor | `test/bookings.test.ts`, `test/vendors.test.ts` |
| Another website sends requests with a visitor's login | Cookies are httpOnly and SameSite=Lax. Changing requests must come from an allowed address. | `test/auth.test.ts` |
| Password guessing | argon2 hashing. 5 wrong tries per email and network, 30 per email, in 15 minutes. Each try is counted before it is checked, so tries sent at the same instant cannot go over this. | `test/auth.test.ts` |
| Code guessing | Codes are hashed, last 10 minutes, work once and stop after a few wrong tries | `test/auth.test.ts` |
| Finding out who has an account | Forgot-password gives the same answer for every email. Login takes the same time. | `test/auth.test.ts` |
| Fake payment messages | Razorpay signature is checked on both the checkout result and the webhook. The server sets every amount. | `test/money.test.ts` |
| A payment message arrives twice or late | Each is handled once. Money that no longer matches a booking is refunded. | `test/money.test.ts` |
| Aadhaar misuse | Only the last 4 digits are stored. Scans are private, opened by short-lived signed links, and each opening is logged. Vendors are asked for the masked copy. | `test/vendors.test.ts` |
| Harmful uploads | Type is checked by content. 10 MB limit. | `test/vendors.test.ts` |
| Secrets leaking | They come only from host settings. The server refuses to start when one is missing. | `test/foundation.test.ts` |

## Known and accepted
- `pnpm audit` on hvac-app reports 2 moderate issues in `semver`, a build tool inside Next.js. It never handles visitor input. It clears when Next.js updates.
- There is no two-step login for admins yet. Use a long, unique password.

## Before real customers
- Write the privacy policy and terms. The product stores phone numbers, addresses and identity documents.
- Decide how long to keep the documents of rejected vendors.
