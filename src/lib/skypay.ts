import "server-only";

import crypto from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * SkyPay gateway — server-side only.
 *
 * Docs: https://skypay.dev/guides (docs.skypay.dev was returning 526 when
 * this was written, so the shapes below are defensive: every field is read
 * from the first place it might live rather than assuming one schema).
 *
 * Two ways to open a checkout:
 *   1. POST {base}/api/v1/checkout/payment-link   (server → server, preferred)
 *   2. GET  {base}/checkout?ck=…&amount=…&code=…  (redirect the browser)
 * Both end up at the hosted checkout. We prefer (1) because the amount is
 * built server-side and the customer never gets a URL they can edit.
 *
 * Settling:
 *   GET {base}/api/v1/checkout/payments-verify/{code}   with  Key: <api key>
 *   Only data.status === "complete" counts as paid, and the returned amount
 *   has to match orders.total before anything is marked paid.
 */

const DEFAULT_BASE_URL = "https://app.skypay.dev";

export type SkypayEnvironment = "sandbox" | "live";

export interface SkypayConfig {
  apiKey: string;
  baseUrl: string;
  environment: SkypayEnvironment;
  webhookSecret: string;
  checkoutToken: string;
  /** True when an API key is present, i.e. link creation + verify both work. */
  configured: boolean;
}

export function skypayConfig(): SkypayConfig {
  const apiKey = (process.env.SKYPAY_API_KEY ?? "").trim();
  const baseUrl = (process.env.SKYPAY_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const environment: SkypayEnvironment =
    (process.env.SKYPAY_ENV ?? "").trim().toLowerCase() === "live" ? "live" : "sandbox";
  const webhookSecret = (process.env.SKYPAY_WEBHOOK_SECRET ?? "").trim();
  const checkoutToken = (process.env.SKYPAY_CHECKOUT_CK ?? "").trim();

  return {
    apiKey,
    baseUrl,
    environment,
    webhookSecret,
    checkoutToken,
    configured: apiKey.length > 0,
  };
}

/** Public flag for UI: is online payment available at all right now? */
export function isSkypayEnabled(): boolean {
  return skypayConfig().configured;
}

// ─────────────────────────────────────────────────────────────────────────────
// Starting a payment
// ─────────────────────────────────────────────────────────────────────────────

export interface SkypayCheckoutInput {
  /** Order total in NPR. Sent as a whole rupee amount. */
  amount: number;
  /** Our order number — SkyPay's `code`, and the key we verify against later. */
  code: string;
  name?: string;
  successUrl: string;
  failureUrl: string;
}

export interface SkypayCheckoutSession {
  url: string;
  /** Which route produced the URL — useful in logs. */
  via: "api" | "redirect";
}

interface SkypayEnvelope {
  status?: boolean | string;
  message?: string;
  data?: Record<string, unknown> | null;
  url?: string;
  ck?: string;
  [key: string]: unknown;
}

function money(amount: number): string {
  return String(Math.round(Number(amount)));
}

/** Hand-built hosted-checkout URL (docs: "Build the URL yourself"). */
export function buildSkypayCheckoutUrl(
  input: SkypayCheckoutInput,
  cfg: SkypayConfig = skypayConfig()
): string | null {
  const ck = cfg.checkoutToken;
  if (!ck) return null;

  const qs = new URLSearchParams({
    ck,
    amount: money(input.amount),
    code: input.code,
    success_url: input.successUrl,
    failure_url: input.failureUrl,
    environment: cfg.environment,
  });
  if (input.name) qs.set("name", input.name);

  return `${cfg.baseUrl}/checkout?${qs.toString()}`;
}

/**
 * Create a SkyPay payment link server-side. Falls back to the redirect-style
 * URL when the API call fails and a checkout token (ck) is configured, so a
 * gateway hiccup does not lose the sale.
 */
export async function createSkypayCheckout(
  input: SkypayCheckoutInput
): Promise<SkypayCheckoutSession> {
  const cfg = skypayConfig();

  if (cfg.configured) {
    try {
      const res = await fetch(`${cfg.baseUrl}/api/v1/checkout/payment-link`, {
        method: "POST",
        headers: {
          Key: cfg.apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          amount: Math.round(Number(input.amount)),
          code: input.code,
          ...(input.name ? { name: input.name } : {}),
          success_url: input.successUrl,
          failure_url: input.failureUrl,
          environment: cfg.environment,
        }),
        cache: "no-store",
      });

      const json = (await res.json().catch(() => null)) as SkypayEnvelope | null;
      const data = (json?.data ?? null) as Record<string, unknown> | null;
      const url =
        (typeof data?.url === "string" && data.url) ||
        (typeof json?.url === "string" && json.url) ||
        "";

      if (res.ok && url) return { url, via: "api" };

      console.error("[skypay] payment-link failed:", res.status, json);
      if (!res.ok) {
        const msg = (typeof json?.message === "string" && json.message) || `HTTP ${res.status}`;
        // Fall through to the redirect URL if we have a ck; otherwise surface it.
        const fallback = buildSkypayCheckoutUrl(input, cfg);
        if (fallback) return { url: fallback, via: "redirect" };
        throw new Error(`SkyPay could not start the payment (${msg}).`);
      }
      // 200 but no url — treat as a broken response.
      const fallback = buildSkypayCheckoutUrl(input, cfg);
      if (fallback) return { url: fallback, via: "redirect" };
      throw new Error("SkyPay did not return a checkout link.");
    } catch (err) {
      const fallback = buildSkypayCheckoutUrl(input, cfg);
      if (fallback) {
        console.error("[skypay] payment-link error, using redirect URL:", err);
        return { url: fallback, via: "redirect" };
      }
      throw err;
    }
  }

  const fallback = buildSkypayCheckoutUrl(input, cfg);
  if (fallback) return { url: fallback, via: "redirect" };

  throw new Error("Online payment is not available right now.");
}

// ─────────────────────────────────────────────────────────────────────────────
// Verifying a payment
// ─────────────────────────────────────────────────────────────────────────────

export interface SkypayVerification {
  /** True only when SkyPay says the payment is complete. */
  paid: boolean;
  /** complete | pending | waiting | cancelled | failed | invalid | "" */
  status: string;
  /** Amount reported by the gateway, in NPR. null when absent from the reply. */
  amount: number | null;
  raw: unknown;
}

function firstNumber(...candidates: unknown[]): number | null {
  for (const c of candidates) {
    if (c === null || c === undefined || c === "") continue;
    const n = Number(c);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function firstString(...candidates: unknown[]): string {
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return "";
}

export async function verifySkypayPayment(code: string): Promise<SkypayVerification> {
  const cfg = skypayConfig();
  if (!cfg.configured) throw new Error("SkyPay is not configured.");

  const res = await fetch(
    `${cfg.baseUrl}/api/v1/checkout/payments-verify/${encodeURIComponent(code)}`,
    {
      headers: { Key: cfg.apiKey, Accept: "application/json" },
      cache: "no-store",
    }
  );

  const json = (await res.json().catch(() => null)) as SkypayEnvelope | null;
  const data = (json?.data ?? null) as Record<string, unknown> | null;

  if (!res.ok) {
    console.error("[skypay] verify failed:", res.status, json);
    return { paid: false, status: "", amount: null, raw: json };
  }

  const status = firstString(data?.status, json?.status).toLowerCase();
  const amount = firstNumber(
    data?.amount,
    data?.total,
    data?.paid_amount,
    data?.paidAmount,
    data?.payment_amount
  );

  return { paid: status === "complete", status, amount, raw: json };
}

// ─────────────────────────────────────────────────────────────────────────────
// Settling an order (called from the return URL and the webhook)
// ─────────────────────────────────────────────────────────────────────────────

export interface SettleResult {
  ok: boolean;
  reason: string;
  status?: string;
}

/**
 * Verify `orderNo` with SkyPay and, if the payment is complete and the amount
 * matches the order total, mark it paid. Idempotent: the update is guarded by
 * `payment_status != 'paid'`, so the return URL and a webhook can both call it.
 */
export async function settleSkypayOrder(orderNo: string): Promise<SettleResult> {
  if (!orderNo) return { ok: false, reason: "missing_order" };

  const admin = createAdminClient();
  const { data: order, error: orderErr } = await admin
    .from("orders")
    .select("id, order_no, total, payment_status, status, payment_method, payment_reference")
    .eq("order_no", orderNo)
    .maybeSingle();

  if (orderErr) {
    console.error("[skypay] order lookup failed:", orderErr);
    return { ok: false, reason: "lookup_failed" };
  }
  if (!order) return { ok: false, reason: "order_not_found" };
  if (order.payment_status === "paid") return { ok: true, reason: "already_paid" };
  if (order.payment_method !== "skypay") return { ok: false, reason: "not_a_skypay_order" };

  let v: SkypayVerification;
  try {
    v = await verifySkypayPayment(order.order_no);
  } catch (err) {
    console.error("[skypay] verify threw:", err);
    return { ok: false, reason: "verify_error" };
  }

  if (!v.paid) return { ok: false, reason: `payment_${v.status || "unknown"}`, status: v.status };

  const orderTotal = Number(order.total);
  if (v.amount === null) {
    // The amount is the one field the public guides did not show. Until the
    // live response is confirmed to carry it, refuse to settle rather than
    // risk fulfilling an underpayment. Set SKYPAY_ALLOW_MISSING_AMOUNT=1 only
    // after checking a real verify response.
    if (process.env.SKYPAY_ALLOW_MISSING_AMOUNT !== "1") {
      console.error(
        `[skypay] ${order.order_no}: verify returned no amount — not settling.`,
        v.raw
      );
      return { ok: false, reason: "amount_missing" };
    }
  } else if (Math.abs(v.amount - orderTotal) > 0.5) {
    console.error(
      `[skypay] ${order.order_no}: amount mismatch — gateway ${v.amount}, order ${orderTotal}`
    );
    await admin.from("order_events").insert({
      order_id: order.id,
      status: order.status,
      note: `SkyPay reported ${v.amount} but the order total is ${orderTotal}. Not marked paid — check the payment in SkyPay.`,
    });
    return { ok: false, reason: "amount_mismatch" };
  }

  // A paid order needs no manual review: it moves straight from pending to
  // confirmed in the same write, so the workshop can start on it immediately.
  const nextStatus = order.status === "pending" ? "confirmed" : order.status;

  const { data: updated, error: updErr } = await admin
    .from("orders")
    .update({
      payment_status: "paid",
      paid_at: new Date().toISOString(),
      paid_by: "skypay",
      payment_reference: order.payment_reference || `skypay:${order.order_no}`,
      status: nextStatus,
    })
    .eq("id", order.id)
    .neq("payment_status", "paid")
    .select("id");

  if (updErr) {
    console.error("[skypay] could not mark order paid:", updErr);
    return { ok: false, reason: "update_failed" };
  }
  if (!updated || updated.length === 0) return { ok: true, reason: "already_paid" };

  await admin.from("order_events").insert({
    order_id: order.id,
    status: nextStatus,
    note:
      nextStatus !== order.status
        ? `Payment received via SkyPay (Rs. ${orderTotal}). Order confirmed automatically.`
        : `Payment received via SkyPay (Rs. ${orderTotal}).`,
  });

  return { ok: true, reason: "paid" };
}

// ─────────────────────────────────────────────────────────────────────────────
// Webhook
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Header: SkyPay-Signature: t=<unix>,v1=<hex hmac_sha256(secret, "{t}.{body}")>
 */
export function verifySkypaySignature(
  header: string | null,
  rawBody: string,
  secret: string
): boolean {
  if (!header || !secret) return false;

  let timestamp = "";
  const signatures: string[] = [];

  for (const part of header.split(",")) {
    const [k, ...rest] = part.trim().split("=");
    const value = rest.join("=");
    if (!k || value === undefined) continue;
    if (k.trim() === "t") timestamp = value.trim();
    if (k.trim() === "v1") signatures.push(value.trim());
  }

  if (!timestamp || signatures.length === 0) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const a = Buffer.from(expected, "utf8");
  return signatures.some((sig) => {
    const b = Buffer.from(sig, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

/** Find the order code in the webhook payload, whatever shape it arrives in. */
export function extractSkypayCode(payload: unknown): string {
  const seen = new Set<unknown>();
  const queue: unknown[] = [payload];
  const KEYS = ["code", "order_code", "orderCode", "reference", "order_id"];

  let scanned = 0;
  while (queue.length && scanned < 400) {
    const node = queue.shift();
    scanned += 1;
    if (!node || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);

    if (Array.isArray(node)) {
      queue.push(...node);
      continue;
    }

    const obj = node as Record<string, unknown>;
    for (const key of KEYS) {
      const val = obj[key];
      if (typeof val === "string" && /^DRK-[A-Z0-9-]+$/i.test(val.trim())) {
        return val.trim();
      }
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === "object") queue.push(val);
    }
  }
  return "";
}
