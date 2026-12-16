import { PaymentMethod } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { toPaymentMethod } from "./settleRazorpayPayment";

describe("toPaymentMethod", () => {
  it("maps Razorpay methods we track", () => {
    expect(toPaymentMethod("upi")).toBe(PaymentMethod.UPI);
    expect(toPaymentMethod("CARD")).toBe(PaymentMethod.CARD);
  });
  it("falls back to UNKNOWN for the rest", () => {
    expect(toPaymentMethod("netbanking")).toBe(PaymentMethod.UNKNOWN);
    expect(toPaymentMethod("")).toBe(PaymentMethod.UNKNOWN);
  });
});
