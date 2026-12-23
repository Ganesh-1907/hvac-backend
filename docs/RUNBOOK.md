# Runbook

## 1. Put a test version online (all possible from a phone browser)

**Do the API first.** Every push to hvac-app's `main` publishes the website, and it does not work without the API.

You need accounts at Render (API and database), Vercel (website), and an email sender such as Brevo or Resend. Render's API and database plans here are paid. Check the current price before you confirm.

1. **Email.** In the email service, create SMTP details. Put them together as `smtp://USER:PASSWORD@HOST:587`. If the user name contains `@`, write it as `%40`.
2. **API.** In Render choose New > Blueprint and pick `hvac-backend`. It reads `render.yaml`. Fill in:
   - `SMTP_URL` and `MAIL_FROM`
   - `TEST_ACCOUNTS_PASSWORD`: a password you choose for the test logins, at least 10 characters
   - `WEB_URL` and `ALLOWED_ORIGINS`: the website address from step 3. For now use `https://example.com`.
   - Leave the Razorpay and S3 values empty for now.
3. **Website.** `hvac-app` is already connected to Vercel. Open the project, then Settings > Environment Variables, and add `API_URL` to the Render address, such as `https://hvac-backend.onrender.com`, with no slash at the end. Then redeploy.
4. **Connect them.** In Render, set `WEB_URL` and `ALLOWED_ORIGINS` to the Vercel address, exactly, with `https://` and no slash at the end.
5. Open the website and sign in with the test logins: `customer@test.example`, `vendor1@test.example`, `vendor2@test.example`, `admin@test.example`.

`API_URL` is read when the website is built. After changing it, redeploy in Vercel.

**Uploads:** with `STORAGE=local`, uploaded documents and photos disappear at each deploy. That is fine for a first look. For anything more, create a private S3-compatible bucket and set `STORAGE=s3` and the `S3_` values.

## 2. Razorpay

1. In the Razorpay dashboard switch to **Test mode** and create API keys. Enter them in Render as `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`. Never put them in chat or GitHub.
2. Add a webhook: `https://YOUR-API/api/payments/webhook`, events `payment.captured` and `payment.failed`. Choose a long random secret and enter it as `RAZORPAY_WEBHOOK_SECRET`.
3. Set `PAYMENT_GATEWAY=razorpay`. Make one test payment and one refund, and check both in the Razorpay dashboard.

## 3. Go live

- [ ] Final rate card entered in Admin > Services. Then turn on "Prices are final" in Settings.
- [ ] A CA has confirmed the invoice format, who the supplier is, and the GST rules
- [ ] Commission, timers, refund rules and payment flow checked in Settings
- [ ] Privacy policy and terms published
- [ ] Private bucket in use (`STORAGE=s3`)
- [ ] **New, empty database** for production, so no test logins or test bookings exist
- [ ] `APP_ENV=production`, live Razorpay keys, a new webhook for live mode, and no `TEST_ACCOUNTS_PASSWORD`
- [ ] `APP_ENV`, `PAYMENT_GATEWAY` and `STORAGE` also changed in `render.yaml`. That file still holds the test values, and a later sync from it could bring test payments back.
- [ ] First admin created: `ADMIN_EMAIL=... ADMIN_PASSWORD=... node dist/db/create-admin.js` in Render's Shell
- [ ] Daily database backup is on, and one restore has been tried
- [ ] Alert set on `/api/health`
- [ ] One real booking for a small amount, paid, completed and refunded
- [ ] Tried on a real Android phone and an iPhone

## 4. Daily operation

| You see | Do this |
|---|---|
| "Need attention" on the admin overview | Open the booking and read the red message. Move it to a vendor, or cancel it with a full refund. |
| A refund failed | Open the booking and press Retry. The reason is shown there, often a low Razorpay balance. |
| "Emails failed" on the admin overview | Check `SMTP_URL` and the email account. People may have missed codes and updates. |
| "Background work is late" | Offers and unpaid bookings are not moving on. Restart the API and read its log. |
| "Awaiting vendor" | No vendor was free or in range. The system tries again every minute. You can choose a vendor yourself. |
| Vendors to be paid | Pay from your bank, then record the reference in Commission and payouts. |

## 5. Problems

| Problem | Likely cause |
|---|---|
| The API does not start | The log names the missing setting |
| "This request came from an unknown website" or every button fails | `ALLOWED_ORIGINS` does not match the website address exactly |
| No signup codes | Wrong `SMTP_URL`, or the sender address is not verified. The log says `Email ... failed`. |
| Everyone is told "Too many signups from this network" | `TRUST_PROXY` is wrong. See below. |

**`TRUST_PROXY`** is the number of servers between the visitor and the API. With the wrong number, all visitors look like one person and share the limits. It is 1 behind a single load balancer. With Vercel in front of Render it is about 3. To check after hosting: enter a wrong password 5 times for a test login on Wi-Fi until it says "Too many failed attempts", then try the right password on mobile data. That must work. If it does not, change the number by one and repeat.

## 6. Update and undo

- Every deploy applies database changes by itself, before the new version starts.
- To undo a bad deploy, use Rollback in Render or Vercel. Database changes stay, so a release that removes a column needs a backup first.

## 7. Mobile app later

`pnpm build:app` in hvac-app makes the files for Capacitor. `pnpm app:apk` there makes an Android test app. The backend must have `capacitor://localhost,https://localhost` in `ALLOWED_ORIGINS`. For Google Play you also need a signing key (keep it safe: every update needs the same one), a developer account and a privacy policy. The iPhone app needs a Mac.
