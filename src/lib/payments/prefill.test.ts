import { describe, expect, it } from "vitest";
import { toPrefill } from "./prefill";

const base = { firstName: null, fullName: "", phone: null, email: null };

describe("toPrefill", () => {
  it("strips the Indian country code from the mobile", () => {
    expect(toPrefill({ ...base, phone: "+919876543210" }).contact).toBe("9876543210");
    expect(toPrefill({ ...base, phone: "9876543210" }).contact).toBe("9876543210");
  });
  it("leaves out numbers Razorpay can't take as an Indian mobile", () => {
    expect(toPrefill({ ...base, phone: "+14155550100" }).contact).toBeUndefined();
    expect(toPrefill({ ...base, phone: "12345" }).contact).toBeUndefined();
  });
  it("prefers the full name and skips blanks", () => {
    expect(toPrefill({ ...base, firstName: "Meera", fullName: "Meera Rao" }).name).toBe("Meera Rao");
    expect(toPrefill({ ...base, firstName: "Meera" }).name).toBe("Meera");
    expect(toPrefill(base)).toEqual({});
  });
  it("keeps only real email addresses", () => {
    expect(toPrefill({ ...base, email: " a@b.co " }).email).toBe("a@b.co");
    expect(toPrefill({ ...base, email: "nope" }).email).toBeUndefined();
  });
});
