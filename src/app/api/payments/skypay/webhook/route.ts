import { NextResponse, type NextRequest } from "next/server";
import {
  extractSkypayCode,
  settleSkypayOrder,
  skypayConfig,
  verifySkypaySignature,
} from "@/lib/skypay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * SkyPay webhook receiver.
 *
 * Header:  SkyPay-Signature: t=<unix>,v1=<hex hmac_sha256(secret, "{t}.{body}")>
 * Events:  payment.created | payment.waiting | payment.completed |
 *          payment.failed | payment.cancelled | payment.refunded
 *
 * The event name is not trusted to decide anything: whenever an order code can
 * be found in the payload we re-verify that order with SkyPay's API and settle
 * it from the authoritative response. So a spoofed or replayed event cannot
 * mark an order paid even if the signature check were bypassed.
 */
export async function POST(req: NextRequest) {
  const cfg = skypayConfig();
  const raw = await req.text();
  const signature = req.headers.get("skypay-signature");

  if (!cfg.webhookSecret) {
    console.error("[skypay] webhook received but SKYPAY_WEBHOOK_SECRET is not set");
    return NextResponse.json(
      { ok: false, error: "Webhook secret not configured." },
      { status: 500 }
    );
  }

  if (!verifySkypaySignature(signature, raw, cfg.webhookSecret)) {
    console.error("[skypay] webhook signature rejected");
    return NextResponse.json({ ok: false, error: "Invalid signature." }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON." }, { status: 400 });
  }

  const code = extractSkypayCode(payload);
  if (!code) {
    console.error("[skypay] webhook had no order code:", raw.slice(0, 2000));
    return NextResponse.json({ ok: true, ignored: "no order code" });
  }

  const result = await settleSkypayOrder(code);

  // Ask SkyPay to retry when the failure was on our side, so a transient
  // hiccup cannot leave a paid order looking unpaid.
  const retryable = ["verify_error", "lookup_failed", "update_failed"].includes(result.reason);
  return NextResponse.json(
    { ok: !retryable, order: code, result: result.reason },
    { status: retryable ? 500 : 200 }
  );
}
