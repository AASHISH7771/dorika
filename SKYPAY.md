# SkyPay — online payments

SkyPay aggregates Nepali providers (eSewa, Khalti, ConnectIPS, Fonepay, …) behind
one hosted checkout and one verify call. This is how the shop is wired to it.

Status: **sandbox (test) mode**. Live needs KYC approval on the SkyPay account
plus `SKYPAY_ENV=live`.

## Flow

```
Customer → /checkout → picks "Pay online"
   ↓  POST /api/orders (order saved: payment_method = skypay, payment_status = pending)
   ↓  server creates a payment link → returns checkout_url
Browser → https://app.skypay.dev/checkout?…&code=DRK-XXXXXX
   ↓  customer pays
   ↓  SkyPay redirects to  /api/payments/skypay/return?order=DRK-XXXXXX
   ↓  webhook POST /api/payments/skypay/webhook  (SkyPay-Signature)
Both → settleSkypayOrder(order_no):
   GET /api/v1/checkout/payments-verify/DRK-XXXXXX  with  Key: <api key>
   paid only when  data.status === "complete"  AND  amount === orders.total
   → orders.payment_status = paid, paid_at, paid_by = skypay
   → orders.status = confirmed (when it was pending) — no manual step
```

The redirect is never trusted on its own — anyone can open it. Every settle
re-verifies against SkyPay's API, and the DB update is guarded so the return
URL and the webhook can both fire for the same order safely.

## Automatic only — no manual payment methods

Checkout offers exactly two options: **Pay online** (SkyPay, settled and
confirmed automatically) and **Cash on Delivery** (marked paid automatically
when the order is marked Delivered).

The old manual eSewa / Khalti / bank-transfer flow is retired:

- `POST /api/orders` rejects `esewa`, `khalti` and `bank_transfer` with HTTP 400.
- The admin Settings page only has the Cash on Delivery toggle; saving forces
  `esewa_enabled`, `khalti_enabled` and `bank_enabled` to `false` and leaves the
  previously saved numbers in the database untouched.
- Old orders that used those methods still display with their labels.

## Files

| File | Job |
|---|---|
| `src/lib/skypay.ts` | config, create payment link, verify, settle, webhook signature |
| `src/app/api/orders/route.ts` | creates the order, returns `checkout_url` for skypay orders |
| `src/app/api/payments/skypay/return/route.ts` | success_url handler → verify → confirmation page |
| `src/app/api/payments/skypay/webhook/route.ts` | signed event receiver → verify → settle |
| `src/app/api/payments/skypay/start/route.ts` | "Try payment again" for an unpaid order |
| `src/components/checkout/checkout-client.tsx` | "Pay online" option + redirect |
| `supabase/07_skypay.sql` | adds `skypay` to the `payment_method` enum |

## Environment variables

| Var | Value / notes |
|---|---|
| `SKYPAY_API_KEY` | `sk_…` secret, server-only. Shown once at key creation — never `NEXT_PUBLIC_` |
| `SKYPAY_ENV` | `sandbox` or `live` |
| `SKYPAY_BASE_URL` | `https://app.skypay.dev` (default) |
| `SKYPAY_CHECKOUT_CK` | `ck_…` checkout token — only used as a redirect fallback if the link API fails |
| `SKYPAY_WEBHOOK_SECRET` | `whsec_…` from SkyPay → Webhooks → Add endpoint |
| `SKYPAY_ALLOW_MISSING_AMOUNT` | leave **empty**. Settling is refused if verify returns no amount; set to `1` only after confirming a real verify response carries it |

Also required: `NEXT_PUBLIC_SITE_URL` (should be `https://dorika.shop`, used for
the return and failure URLs) and `SUPABASE_SERVICE_ROLE_KEY` (settle writes
bypass RLS).

## Dashboard setup (SkyPay)

- **API keys** — `app.skypay.dev/api-key`. The secret is shown only once; the
  list shows a short preview that does **not** work as the key.
- **Webhook** — `app.skypay.dev/user/webhooks` → Add endpoint →
  `https://dorika.shop/api/payments/skypay/webhook`, events `*`.
  Signature header: `SkyPay-Signature: t=<unix>,v1=<hmac_sha256(secret, "{t}.{body}")>`.
- **Providers** — `app.skypay.dev/user/payment-providers`. A provider must be
  active or checkout shows "No Payment Methods Available" to the customer.

## Notes / gotchas

- `docs.skypay.dev` was returning Cloudflare 526 while this was written; the
  shapes used here come from `skypay.dev/guides`, the dashboard and direct API
  responses. Every field is read defensively.
- The payment-link API response is `{status, message, data:{url, ck, amount, code, environment, …}}`.
- Verify for a code with no completed payment returns HTTP 500
  `{"status":false,"message":"Expired or Invalid Payment"}` — treated as not paid.
- To go live: finish KYC, switch `SKYPAY_ENV=live` on Render, redeploy, and
  repeat one real small payment before announcing it.
