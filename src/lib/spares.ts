import { Prisma, SpareKind, SpareStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./prisma";
import { AppError } from "../middleware/errorHandler";

/**
 * Spare spots: a spare movie ticket, an open place in a game, seats at a
 * table. Posting and claiming are free on NYTO; any price is paid to the
 * poster directly, and a movie ticket can never ask more than its printed
 * price (no scalping).
 */

/** Claims close this long before the start, so nobody races to a show. */
export const CLAIM_CLOSES_BEFORE_MS = 15 * 60_000;
/** A new post needs at least this long before the start. */
export const POST_CLOSES_BEFORE_MS = 30 * 60_000;
/** The ticket image unlocks for the claimer this long before the start. */
export const TICKET_UNLOCKS_BEFORE_MS = 60 * 60_000;
/** Open posts one member may have at a time. */
export const MAX_OPEN_POSTS = 5;
/** Decoded ticket image cap. */
export const MAX_TICKET_BYTES = 1_200_000;

const TICKET_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;

// ── Geography ──────────────────────────────────────────────────────────────

export type Point = { lat: number; lng: number };

/** Great-circle distance in km (haversine). Free: no maps API involved. */
export function distanceKm(a: Point, b: Point): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const validPoint = (lat: number, lng: number) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

/**
 * Reads a map point out of a Google Maps URL. The precise place pin
 * (`!3d…!4d…`) wins over the camera centre (`@lat,lng`), which wins over a
 * query (`?q=lat,lng`).
 */
export function pointFromMapsUrl(url: string): Point | null {
  const decoded = (() => {
    try {
      return decodeURIComponent(url);
    } catch {
      return url;
    }
  })();
  const patterns = [
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /[?&](?:q|query|ll|destination|center)=(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/,
    /\/place\/(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/,
  ];
  for (const re of patterns) {
    const m = decoded.match(re);
    if (!m) continue;
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (validPoint(lat, lng)) return { lat, lng };
  }
  return null;
}

const MAPS_HOSTS = new Set(["maps.app.goo.gl", "goo.gl", "maps.google.com", "www.google.com", "google.com", "www.google.co.in", "google.co.in"]);

/**
 * Turns a pasted Google Maps link (short share links included) into a map
 * point. Only Google Maps hosts over HTTPS are followed, one hop at a time,
 * so this can never be pointed at anything else.
 */
export async function resolveMapsLink(raw: string, fetcher: typeof fetch = fetch): Promise<Point> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new AppError("That doesn’t look like a Google Maps link.");
  }
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== "https:" || !MAPS_HOSTS.has(url.hostname)) {
      throw new AppError("Paste a link from Google Maps (Share → Copy link).");
    }
    const direct = pointFromMapsUrl(url.toString());
    if (direct) return direct;
    const res = await fetcher(url.toString(), { method: "GET", redirect: "manual", signal: AbortSignal.timeout(6000) });
    const next = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && next) {
      url = new URL(next, url);
      continue;
    }
    // Some pages carry the point only in their body.
    const body = (await res.text()).slice(0, 200_000);
    const inBody = pointFromMapsUrl(body);
    if (inBody) return inBody;
    break;
  }
  throw new AppError("Couldn’t find a place in that link. Open the place in Google Maps, tap Share, then Copy link.");
}

// ── Input ──────────────────────────────────────────────────────────────────

const base = z.object({
  title: z.string().trim().min(2).max(80),
  venueName: z.string().trim().min(2).max(100),
  area: z.string().trim().max(60).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  startsAt: z.coerce.date(),
  spots: z.number().int().min(1).max(20),
  note: z.string().trim().max(280).optional(),
});

export const createSpareSchema = z.discriminatedUnion("kind", [
  base.extend({
    kind: z.literal("MOVIE"),
    spots: z.number().int().min(1).max(10),
    seats: z.string().trim().min(1).max(60),
    faceValue: z.number().int().min(0).max(5000),
    pricePerSpot: z.number().int().min(0).max(5000),
    ticketImage: z.string().max(2_000_000).optional(),
    ticketMime: z.enum(TICKET_MIMES).optional(),
  }),
  base.extend({ kind: z.literal("SPORTS"), pricePerSpot: z.number().int().min(0).max(5000).default(0) }),
  base.extend({ kind: z.literal("DINING"), pricePerSpot: z.number().int().min(0).max(10000).nullable().default(null) }),
]);

export type CreateSpareInput = z.infer<typeof createSpareSchema>;

function decodeTicket(b64: string): Buffer {
  const clean = b64.replace(/^data:[^;]+;base64,/, "");
  if (!/^[A-Za-z0-9+/=\s]+$/.test(clean)) throw new AppError("The ticket image couldn’t be read. Try another photo.");
  const buf = Buffer.from(clean, "base64");
  if (buf.length === 0) throw new AppError("The ticket image is empty.");
  if (buf.length > MAX_TICKET_BYTES) throw new AppError("That ticket image is too large. Try a screenshot instead.", 413);
  return buf;
}

// ── Views ──────────────────────────────────────────────────────────────────

const listSelect = {
  id: true,
  kind: true,
  title: true,
  venueName: true,
  area: true,
  lat: true,
  lng: true,
  startsAt: true,
  spots: true,
  pricePerSpot: true,
  faceValue: true,
  seats: true,
  note: true,
  status: true,
  posterId: true,
  createdAt: true,
  poster: { select: { firstName: true, verificationStatus: true } },
  claims: { select: { userId: true, count: true, user: { select: { firstName: true } } } },
  ticket: { select: { postId: true } },
} satisfies Prisma.SparePostSelect;

type Row = Prisma.SparePostGetPayload<{ select: typeof listSelect }>;

export type SpareView = ReturnType<typeof toView>;

export function toView(row: Row, viewerId: string | undefined, from: Point | null, now = new Date()) {
  const taken = row.claims.reduce((n, c) => n + c.count, 0);
  const mine = row.claims.find((c) => c.userId === viewerId);
  const isPoster = row.posterId === viewerId;
  const closesAt = new Date(row.startsAt.getTime() - CLAIM_CLOSES_BEFORE_MS);
  const unlocksAt = new Date(row.startsAt.getTime() - TICKET_UNLOCKS_BEFORE_MS);
  const point = row.lat != null && row.lng != null ? { lat: row.lat, lng: row.lng } : null;
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    venueName: row.venueName,
    area: row.area,
    lat: row.lat,
    lng: row.lng,
    startsAt: row.startsAt.toISOString(),
    spots: row.spots,
    spotsLeft: Math.max(0, row.spots - taken),
    pricePerSpot: row.pricePerSpot,
    faceValue: row.faceValue,
    // Seat numbers are for whoever holds them.
    seats: isPoster || mine ? row.seats : null,
    note: row.note,
    status: row.status === SpareStatus.CANCELLED ? "CANCELLED" : now >= closesAt ? "CLOSED" : taken >= row.spots ? "FULL" : "OPEN",
    poster: { firstName: row.poster.firstName ?? "A NYTO member", verified: row.poster.verificationStatus === "APPROVED" },
    distanceKm: point && from ? Math.round(distanceKm(from, point) * 10) / 10 : null,
    hasTicket: row.ticket != null,
    ticketUnlocksAt: row.kind === SpareKind.MOVIE ? unlocksAt.toISOString() : null,
    ticketReady: row.ticket != null && (isPoster || (mine != null && now >= unlocksAt)),
    isPoster,
    claimedCount: mine?.count ?? 0,
    // The poster sees who's coming, by first name only.
    claimers: isPoster ? row.claims.map((c) => ({ firstName: c.user.firstName ?? "A member", count: c.count })) : [],
    createdAt: row.createdAt.toISOString(),
  };
}

// ── Queries ────────────────────────────────────────────────────────────────

/** Open spare spots, nearest first when we know where the viewer is. */
export async function listSpares(opts: { viewerId?: string; from: Point | null; kind?: SpareKind; now?: Date }) {
  const now = opts.now ?? new Date();
  const rows = await prisma.sparePost.findMany({
    where: {
      status: SpareStatus.OPEN,
      startsAt: { gt: new Date(now.getTime() + CLAIM_CLOSES_BEFORE_MS) },
      ...(opts.kind ? { kind: opts.kind } : {}),
      // Hide posts from people the viewer blocked, either way round.
      ...(opts.viewerId
        ? {
            poster: {
              blocks: { none: { blockedId: opts.viewerId } },
              blockedBy: { none: { blockerId: opts.viewerId } },
            },
          }
        : {}),
    },
    select: listSelect,
    orderBy: { startsAt: "asc" },
    take: 100,
  });
  const views = rows.map((r) => toView(r, opts.viewerId, opts.from, now)).filter((v) => v.spotsLeft > 0 || v.claimedCount > 0 || v.isPoster);
  return sortSpares(views);
}

/** Nearest first; posts without a map point after, soonest first. */
export function sortSpares<T extends { distanceKm: number | null; startsAt: string }>(views: T[]): T[] {
  return [...views].sort((a, b) => {
    if (a.distanceKm != null && b.distanceKm != null && a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    if (a.distanceKm != null && b.distanceKm == null) return -1;
    if (a.distanceKm == null && b.distanceKm != null) return 1;
    return a.startsAt.localeCompare(b.startsAt);
  });
}

export async function getSpare(id: string, viewerId: string | undefined, from: Point | null) {
  const row = await prisma.sparePost.findUnique({ where: { id }, select: listSelect });
  if (!row) throw new AppError("This spare spot is gone.", 404);
  return toView(row, viewerId, from);
}

/** What the member posted and what they claimed, upcoming first. */
export async function mySpares(userId: string, now = new Date()) {
  const since = new Date(now.getTime() - 6 * 60 * 60_000);
  const [posted, claimed] = await Promise.all([
    prisma.sparePost.findMany({ where: { posterId: userId, startsAt: { gt: since } }, select: listSelect, orderBy: { startsAt: "asc" } }),
    prisma.sparePost.findMany({
      where: { claims: { some: { userId } }, startsAt: { gt: since } },
      select: listSelect,
      orderBy: { startsAt: "asc" },
    }),
  ]);
  return {
    posted: posted.map((r) => toView(r, userId, null, now)),
    claimed: claimed.map((r) => toView(r, userId, null, now)),
  };
}

// ── Commands ───────────────────────────────────────────────────────────────

export async function createSpare(posterId: string, input: CreateSpareInput, now = new Date()) {
  const poster = await prisma.user.findUnique({ where: { id: posterId }, select: { verificationStatus: true } });
  if (!poster) throw new AppError("Sign in again to post.", 401);
  if (poster.verificationStatus !== "APPROVED") {
    throw new AppError("Verify your identity first. Only verified members can post spare spots.", 403);
  }
  if (input.startsAt.getTime() - now.getTime() < POST_CLOSES_BEFORE_MS) {
    throw new AppError("Post at least 30 minutes before it starts, so someone can get there.");
  }
  if (input.startsAt.getTime() - now.getTime() > 30 * 24 * 60 * 60_000) {
    throw new AppError("Spare spots can be up to 30 days ahead.");
  }
  if ((input.lat == null) !== (input.lng == null)) throw new AppError("The map point is incomplete. Set the location again.");

  let ticket: { data: Buffer; mime: string } | null = null;
  if (input.kind === "MOVIE") {
    if (input.pricePerSpot > input.faceValue) {
      throw new AppError(`Ask ₹${input.faceValue} or less: NYTO doesn’t allow selling tickets above their price.`);
    }
    if (input.ticketImage) {
      if (!input.ticketMime) throw new AppError("The ticket image type is missing.");
      ticket = { data: decodeTicket(input.ticketImage), mime: input.ticketMime };
    }
  }

  const open = await prisma.sparePost.count({ where: { posterId, status: SpareStatus.OPEN, startsAt: { gt: now } } });
  if (open >= MAX_OPEN_POSTS) throw new AppError(`You have ${MAX_OPEN_POSTS} spare spots up already. Cancel one to post another.`);

  const created = await prisma.sparePost.create({
    data: {
      posterId,
      kind: input.kind,
      title: input.title,
      venueName: input.venueName,
      area: input.area || null,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
      startsAt: input.startsAt,
      spots: input.spots,
      pricePerSpot: input.pricePerSpot,
      faceValue: input.kind === "MOVIE" ? input.faceValue : null,
      seats: input.kind === "MOVIE" ? input.seats : null,
      note: input.note || null,
      ...(ticket ? { ticket: { create: { data: new Uint8Array(ticket.data), mime: ticket.mime } } } : {}),
    },
    select: { id: true },
  });
  return getSpare(created.id, posterId, null);
}

/**
 * Claims spots. Serializable, so two people tapping the last ticket at the
 * same moment can't both get it.
 */
export async function claimSpare(postId: string, userId: string, count: number, now = new Date()) {
  if (!Number.isInteger(count) || count < 1 || count > 10) throw new AppError("Pick how many spots you need.");
  await prisma.$transaction(
    async (tx) => {
      const post = await tx.sparePost.findUnique({
        where: { id: postId },
        select: { posterId: true, status: true, startsAt: true, spots: true, claims: { select: { userId: true, count: true } } },
      });
      if (!post || post.status === SpareStatus.CANCELLED) throw new AppError("This spare spot was taken down.", 404);
      if (post.posterId === userId) throw new AppError("That’s your own post.");
      if (post.startsAt.getTime() - now.getTime() < CLAIM_CLOSES_BEFORE_MS) throw new AppError("Too close to the start to claim now.");
      const blocked = await tx.userBlock.findFirst({
        where: {
          OR: [
            { blockerId: post.posterId, blockedId: userId },
            { blockerId: userId, blockedId: post.posterId },
          ],
        },
        select: { blockerId: true },
      });
      if (blocked) throw new AppError("This spare spot isn’t available.", 404);
      const others = post.claims.filter((c) => c.userId !== userId).reduce((n, c) => n + c.count, 0);
      if (others + count > post.spots) {
        const left = post.spots - others;
        throw new AppError(left <= 0 ? "Someone just took the last spot." : `Only ${left} ${left === 1 ? "spot" : "spots"} left.`, 409);
      }
      await tx.spareClaim.upsert({
        where: { postId_userId: { postId, userId } },
        create: { postId, userId, count },
        update: { count },
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return getSpare(postId, userId, null);
}

export async function unclaimSpare(postId: string, userId: string) {
  await prisma.spareClaim.deleteMany({ where: { postId, userId } });
  return getSpare(postId, userId, null);
}

export async function cancelSpare(postId: string, userId: string) {
  const post = await prisma.sparePost.findUnique({ where: { id: postId }, select: { posterId: true } });
  if (!post) throw new AppError("This spare spot is gone.", 404);
  if (post.posterId !== userId) throw new AppError("Only the person who posted it can take it down.", 403);
  await prisma.sparePost.update({ where: { id: postId }, data: { status: SpareStatus.CANCELLED } });
  return getSpare(postId, userId, null);
}

/** The ticket image, for the poster or a claimer once it has unlocked. */
export async function spareTicket(postId: string, userId: string, now = new Date()) {
  const post = await prisma.sparePost.findUnique({
    where: { id: postId },
    select: {
      posterId: true,
      status: true,
      startsAt: true,
      claims: { where: { userId }, select: { userId: true } },
      ticket: { select: { mime: true, data: true } },
    },
  });
  if (!post?.ticket) throw new AppError("No ticket was added to this post.", 404);
  const isPoster = post.posterId === userId;
  if (!isPoster) {
    if (post.claims.length === 0 || post.status === SpareStatus.CANCELLED) throw new AppError("Claim this spot to see the ticket.", 403);
    if (now.getTime() < post.startsAt.getTime() - TICKET_UNLOCKS_BEFORE_MS) {
      throw new AppError("The ticket unlocks an hour before the show.", 403);
    }
  }
  return { mime: post.ticket.mime, data: Buffer.from(post.ticket.data) };
}

export async function reportSpare(postId: string, userId: string, reason: string) {
  const post = await prisma.sparePost.findUnique({ where: { id: postId }, select: { posterId: true } });
  if (!post) throw new AppError("This spare spot is gone.", 404);
  if (post.posterId === userId) throw new AppError("You can take your own post down instead.");
  await prisma.spareReport.upsert({
    where: { postId_userId: { postId, userId } },
    create: { postId, userId, reason },
    update: { reason },
  });
}
