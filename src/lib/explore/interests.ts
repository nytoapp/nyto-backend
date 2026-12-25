import type { PlanCategory } from "./types";

/**
 * Which plan categories each sign-up interest points to. Ids match the app's
 * interest catalogue (lib/features/onboarding/interest_catalog.dart). An
 * interest missing here (pets, astrology…) says nothing about plans, so it is
 * simply ignored.
 */
const BY_CATEGORY: Readonly<Record<PlanCategory, readonly string[]>> = {
  dining: [
    "food", "biryani", "street_food", "tea_coffee", "cooking", "baking", "brunch", "fine_dining",
    "wine", "cocktails", "craft_beer", "desserts", "sushi", "plant_based", "mocktails",
  ],
  sports: [
    "cricket", "football", "badminton", "pickleball", "tennis", "running", "gym", "yoga", "swimming",
    "cycling", "hiking", "climbing", "dance", "martial_arts", "f1",
    "road_trips", "backpacking", "mountains", "camping", "nature", "heritage_walks",
  ],
  art: ["art", "photography", "museums", "design", "writing", "poetry"],
  movies: ["film", "telugu_cinema", "bollywood", "k_drama", "anime", "theatre", "standup"],
  music: ["music", "concerts", "indie", "hip_hop", "edm", "jazz", "classical", "carnatic", "karaoke", "djing", "vinyl"],
  games: ["gaming", "board_games", "chess", "cards", "quizzes", "escape_rooms", "puzzles", "trivia"],
  work: [
    "startups", "tech", "ai", "design", "business", "investing", "product", "marketing", "science",
    "books", "writing", "podcasts",
  ],
};

const CATEGORY_OF: ReadonlyMap<string, PlanCategory> = new Map(
  (Object.entries(BY_CATEGORY) as [PlanCategory, readonly string[]][]).flatMap(([category, ids]) =>
    ids.map((id) => [id, category] as const),
  ),
);

/**
 * The plan categories a member's interests point to, strongest first: a
 * category backed by more of their interests ranks higher; ties keep the
 * order the member picked them in.
 */
export function categoriesForInterests(interests: readonly string[]): PlanCategory[] {
  const weight = new Map<PlanCategory, { count: number; first: number }>();
  interests.forEach((raw, index) => {
    const category = CATEGORY_OF.get(raw.trim().toLowerCase());
    if (!category) return;
    const seen = weight.get(category);
    if (seen) seen.count += 1;
    else weight.set(category, { count: 1, first: index });
  });
  return [...weight.entries()]
    .sort(([, a], [, b]) => b.count - a.count || a.first - b.first)
    .map(([category]) => category);
}
