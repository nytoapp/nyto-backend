import { asArea } from "../hyderabadAreas";
import { publicUserBrief } from "../tableChat";

/**
 * What one member of a group chat may see about another before the event:
 * first name, verified tick, social energy, their one-liner and a soft age
 * range. Never an exact age, birth date, surname, phone or gender.
 */
export type MemberCard = {
  id: string;
  firstName: string;
  initial: string;
  verified: boolean;
  /** "Introvert" | "Ambivert" | "Extrovert", or null when not set. */
  energy: string | null;
  oneLiner: string | null;
  /** e.g. "late 20s"; null without a birth date or outside 18–99. */
  ageRange: string | null;
  /** Interest ids (catalogue keys), at most [MAX_CARD_INTERESTS]. */
  interests: string[];
  /** The area they call home ("Madhapur"); never an exact location. */
  from: string | null;
};

export const MAX_CARD_INTERESTS = 6;

export type MemberCardSource = {
  id: string;
  firstName: string | null;
  fullName: string;
  dateOfBirth: Date | null;
  socialEnergy: string | null;
  tableOneLiner: string | null;
  verificationStatus: string;
  interests: string[];
  homeArea?: string | null;
};

/** Prisma select matching [MemberCardSource]; keep the two in step. */
export const memberCardSelect = {
  id: true,
  firstName: true,
  fullName: true,
  dateOfBirth: true,
  socialEnergy: true,
  tableOneLiner: true,
  verificationStatus: true,
  interests: true,
  homeArea: true,
} as const;

const ENERGY_LABELS: Record<string, string> = {
  introverted: "Introvert",
  ambiverted: "Ambivert",
  extroverted: "Extrovert",
};

export function energyLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return ENERGY_LABELS[raw.trim().toLowerCase()] ?? null;
}

/** Whole years between [dob] and [now], by calendar date. */
export function ageOn(dob: Date, now: Date): number {
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const beforeBirthday =
    now.getUTCMonth() < dob.getUTCMonth() ||
    (now.getUTCMonth() === dob.getUTCMonth() &&
      now.getUTCDate() < dob.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age;
}

/**
 * A soft decade band: 0–3 "early", 4–6 "mid", 7–9 "late". "early 20s" also
 * covers 18 and 19, so nobody under 20 is singled out as a teenager.
 */
export function ageRange(
  dob: Date | null | undefined,
  now = new Date(),
): string | null {
  if (!dob || Number.isNaN(dob.getTime())) return null;
  const age = ageOn(dob, now);
  if (age < 18 || age > 99) return null;
  if (age < 20) return "early 20s";
  const decade = Math.floor(age / 10) * 10;
  const unit = age % 10;
  const band = unit <= 3 ? "early" : unit <= 6 ? "mid" : "late";
  return `${band} ${decade}s`;
}

function cleanOneLiner(raw: string | null): string | null {
  const text = raw?.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > 140 ? `${text.slice(0, 139).trimEnd()}…` : text;
}

export function memberCard(user: MemberCardSource, now = new Date()): MemberCard {
  const brief = publicUserBrief(user);
  return {
    id: brief.id,
    firstName: brief.firstName,
    initial: brief.initial,
    verified: user.verificationStatus === "APPROVED",
    energy: energyLabel(user.socialEnergy),
    oneLiner: cleanOneLiner(user.tableOneLiner),
    ageRange: ageRange(user.dateOfBirth, now),
    interests: [...new Set(user.interests)].slice(0, MAX_CARD_INTERESTS),
    from: asArea(user.homeArea),
  };
}
