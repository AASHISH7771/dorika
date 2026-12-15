import type { Metadata } from "next";
import Link from "next/link";
import { AlertCircle, Check, CreditCard, Package } from "lucide-react";
import { getStoreInfo } from "@/lib/store-info";
import { waHref } from "@/lib/store-types";

export const metadata: Metadata = {
  title: "Order Confirmed",
  robots: { index: false, follow: false },
};

export default async function OrderConfirmationPage({
  searchParams,
}: {
  searchParams: { order?: string; payment?: string };
}) {
  const orderNo = searchParams.order ?? "";
  // "paid" / "pending" / "failed" come from the SkyPay return handler.
  const paymentState = searchParams.payment;
  const paymentIncomplete = paymentState === "pending" || paymentState === "failed";
  const paymentPaid = paymentState === "paid";
  const waMsg = `Hi Dorika, I have a question about order ${orderNo}.`;

  const store = await getStoreInfo();

  return (
    <div className="bg-cream-100">
      <div className="container-page flex min-h-[70vh] items-center justify-center py-16">
        <div className="mx-auto max-w-xl rounded-2xl border border-charcoal-100 bg-white p-8 text-center shadow-card">
          <div
            className={`mx-auto flex h-16 w-16 items-center justify-center rounded-full ${
              paymentIncomplete ? "bg-amber-100" : "bg-green-100"
            }`}
          >
            {paymentIncomplete ? (
              <AlertCircle className="h-8 w-8 text-amber-600" />
            ) : (
              <Check className="h-8 w-8 text-green-600" />
            )}
          </div>
          <h1 className="mt-5 text-3xl font-extrabold">
            {paymentIncomplete
              ? "Order saved — payment not completed"
              : paymentPaid
                ? "Payment received. Thank you!"
                : "Thank you for your order!"}
          </h1>
          <p className="mt-2 text-charcoal-500">
            {paymentIncomplete
              ? "Your order is saved, but we haven't received the payment yet. You can try again below — nothing has been charged."
              : paymentPaid
                ? "We've got your payment and your order is confirmed. We'll start making it right away."
                : "We've received your order. You'll pay in cash when it arrives — we'll keep you updated as it's made and shipped."}
          </p>

          {orderNo && (
            <div className="mt-6 rounded-xl bg-cream-200 p-5">
              <p className="text-sm text-charcoal-400">Your Order ID</p>
              <p className="text-2xl font-extrabold tracking-wide text-terracotta-600">{orderNo}</p>
            </div>
          )}

          {paymentIncomplete && orderNo && (
            <a
              href={`/api/payments/skypay/start?order=${encodeURIComponent(orderNo)}`}
              className="btn-primary btn-lg mt-6 w-full"
            >
              <CreditCard className="h-4 w-4" /> Try payment again
            </a>
          )}

          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            <a
              href={waHref(store, waMsg)}
              target="_blank" rel="noopener noreferrer"
              className="btn-primary btn-lg flex-1 !bg-whatsapp hover:!brightness-110"
            >
              Chat on WhatsApp
            </a>
            <Link href={`/track?order=${orderNo}`} className="btn-outline btn-lg flex-1">
              <Package className="h-4 w-4" /> Track your order
            </Link>
          </div>

          <Link href="/shop" className="btn-ghost btn-md mt-6">
            Continue shopping
          </Link>
        </div>
      </div>
    </div>
  );
}
