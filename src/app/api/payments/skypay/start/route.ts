import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createSkypayCheckout, settleSkypayOrder } from "@/lib/skypay";
import { siteConfig } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Resume payment for an order that already exists — used by the "Pay again"
 * button on the order confirmation page when a customer closed the SkyPay tab
 * before paying.
 *
 * GET /api/payments/skypay/start?order=DRK-XXXXXX → 302 to the hosted checkout
 */
export async function GET(req: NextRequest) {
  const site = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || siteConfig.url).replace(/\/+$/, "");
  const orderNo = (req.nextUrl.searchParams.get("order") ?? "").trim();

  if (!orderNo) return NextResponse.redirect(`${site}/checkout`);

  const admin = createAdminClient();
  const { data: order } = await admin
    .from("orders")
    .select("order_no, total, payment_status, payment_method, customer_name")
    .eq("order_no", orderNo)
    .maybeSingle();

  if (!order || order.payment_method !== "skypay") {
    return NextResponse.redirect(`${site}/checkout`);
  }

  if (order.payment_status === "paid") {
    return NextResponse.redirect(
      `${site}/order-confirmation?order=${encodeURIComponent(order.order_no)}&payment=paid`
    );
  }

  // If the payment actually landed in the meantime, settle instead of charging twice.
  try {
    const check = await settleSkypayOrder(order.order_no);
    if (check.ok) {
      return NextResponse.redirect(
        `${site}/order-confirmation?order=${encodeURIComponent(order.order_no)}&payment=paid`
      );
    }
  } catch {
    // Not paid / not reachable — fall through and open a fresh checkout.
  }

  try {
    const session = await createSkypayCheckout({
      amount: Number(order.total),
      code: order.order_no,
      name: order.customer_name ?? undefined,
      successUrl: `${site}/api/payments/skypay/return?order=${encodeURIComponent(order.order_no)}`,
      failureUrl: `${site}/order-confirmation?order=${encodeURIComponent(order.order_no)}&payment=failed`,
    });
    return NextResponse.redirect(session.url);
  } catch (err) {
    console.error("[skypay] start failed:", err);
    return NextResponse.redirect(
      `${site}/order-confirmation?order=${encodeURIComponent(order.order_no)}&payment=failed`
    );
  }
}
