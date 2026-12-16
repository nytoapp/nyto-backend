import { prisma } from "../prisma";

/** What Razorpay's sheet can fill in for the guest, so they aren't asked twice. */
export type CheckoutPrefill = { name?: string; contact?: string; email?: string };

/**
 * Pure: shape a user's details for Razorpay. Razorpay wants the mobile without
 * the country code; anything that isn't a plain Indian mobile is left out and
 * the guest types it themselves.
 */
export function toPrefill(user: {
  firstName: string | null;
  fullName: string;
  phone: string | null;
  email: string | null;
}): CheckoutPrefill {
  const out: CheckoutPrefill = {};
  const name = user.fullName.trim() || user.firstName?.trim();
  if (name) out.name = name;
  const mobile = user.phone?.replace(/\s+/g, "").match(/^(?:\+?91)?([6-9]\d{9})$/)?.[1];
  if (mobile) out.contact = mobile;
  const email = user.email?.trim();
  if (email && email.includes("@")) out.email = email;
  return out;
}

export async function checkoutPrefill(userId: string): Promise<CheckoutPrefill> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { firstName: true, fullName: true, phone: true, email: true },
  });
  return user ? toPrefill(user) : {};
}
