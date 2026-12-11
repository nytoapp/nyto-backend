import { prisma } from "../prisma";

/**
 * Plan titles for the "From <plan>" line on hello requests, resolved in two
 * queries however many threads there are. Keyed "KIND:id".
 */
export async function originTitles(
  threads: Array<{ originKind: string | null; originId: string | null }>,
): Promise<Map<string, string>> {
  const tableIds = new Set<string>();
  const meetupIds = new Set<string>();
  for (const t of threads) {
    if (!t.originId) continue;
    if (t.originKind === "TABLE") tableIds.add(t.originId);
    else if (t.originKind === "MEETUP") meetupIds.add(t.originId);
  }
  const [tables, meetups] = await Promise.all([
    tableIds.size
      ? prisma.supperTable.findMany({
          where: { id: { in: [...tableIds] } },
          select: { id: true, title: true, venue: { select: { name: true } } },
        })
      : [],
    meetupIds.size
      ? prisma.meetup.findMany({
          where: { id: { in: [...meetupIds] } },
          select: { id: true, title: true },
        })
      : [],
  ]);
  return new Map([
    ...tables.map((t) => [`TABLE:${t.id}`, t.title ?? t.venue.name] as const),
    ...meetups.map((m) => [`MEETUP:${m.id}`, m.title] as const),
  ]);
}
