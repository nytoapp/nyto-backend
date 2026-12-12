/**
 * Why a member came to NYTO, picked in onboarding ("What brings you to
 * NYTO?"). Multi-select; drives which Explore rails lead and whether the
 * Host entry points are promoted.
 */
export const PROFILE_INTENTS = ["discover", "join", "host", "spontaneous"] as const;

export type ProfileIntent = (typeof PROFILE_INTENTS)[number];
