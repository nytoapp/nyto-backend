/**
 * Why a member came to NYTO, picked in onboarding ("What brings you to
 * NYTO?"). Multi-select; drives which Explore rails lead and whether the
 * Host entry points are promoted.
 */
export const PROFILE_INTENTS = ["discover", "join", "host", "spontaneous"] as const;

export type ProfileIntent = (typeof PROFILE_INTENTS)[number];

/**
 * When a member is usually free, picked in onboarding ("Your day in
 * Hyderabad"). Multi-select; NYTO is for the whole day, not only evenings.
 */
export const FREE_TIMES = ["morning", "afternoon", "evening", "weekend"] as const;

export type FreeTime = (typeof FREE_TIMES)[number];

export function isFreeTime(value: string): value is FreeTime {
  return (FREE_TIMES as readonly string[]).includes(value);
}
