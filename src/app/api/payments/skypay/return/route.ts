import { NextResponse, type NextRequest } from "next/server";
import { extractSkypayCode, settleSkypayOrder } from "@/lib/skypay";
import { siteConfig } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * SkyPay sends the customer back here after the hosted checkout finishes.
 *
 * The redirect is only a hint: anyone can open this URL by hand, so nothing is
 * trusted from the query string except the order number, which we then verify
 * against SkyPay's API. Success and failure both land on the order
 * confirmation page with the real state attached.
 */
function orderFromData(raw: string | null): string {
  if (!raw) return "";
  try {
    const decoded = Buffer.from(raw, "base64").toString("utf8");
    return extractSkypayCode(JSON.parse(decoded));
  } catch {
    return "";
  }
}

export async function GET(req: NextRequest) {
  const site = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || siteConfig.url).replace(/\/+$/, "");
  const sp = req.nextUrl.searchParams;

  // We put ?order= on the success_url ourselves; fall back to SkyPay's
  // ?data= payload in case it carries the code.
  const orderNo = (sp.get("order") ?? "").trim() || orderFromData(sp.get("data"));

  if (!orderNo) {
    return NextResponse.redirect(`${site}/checkout?payment=failed`);
  }

  const confirm = (payment: "paid" | "pending") =>
    NextResponse.redirect(
      `${site}/order-confirmation?order=${encodeURIComponent(orderNo)}&payment=${payment}`
    );

  try {
    const result = await settleSkypayOrder(orderNo);
    console.info("[skypay] return", orderNo, result.reason);
    return confirm(result.ok ? "paid" : "pending");
  } catch (err) {
    console.error("[skypay] return handler failed:", err);
    return confirm("pending");
  }
}
