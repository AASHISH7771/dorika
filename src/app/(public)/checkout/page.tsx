import type { Metadata } from "next";
import { CheckoutClient } from "@/components/checkout/checkout-client";
import { getSettings } from "@/lib/queries";
import { isSkypayEnabled } from "@/lib/skypay";

// Reads a runtime env flag (SKYPAY_API_KEY) so enabling/rotating the gateway
// does not need a rebuild to show up at checkout.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Checkout",
  description: "Guest checkout. No account required.",
  robots: { index: false, follow: false },
};

export default async function CheckoutPage() {
  const settings = await getSettings();
  return (
    <div className="bg-cream-100">
      <div className="container-page py-10">
        <h1 className="mb-8 text-3xl font-extrabold">Checkout</h1>
        <CheckoutClient settings={settings} skypayEnabled={isSkypayEnabled()} />
      </div>
    </div>
  );
}
