import { categoriesForInterests } from "../lib/explore/interests";
import { isFreeTime } from "../lib/profileIntents";
import { prisma } from "../lib/prisma";
import { CITIES } from "../lib/cities";
import { PlanAudience, PlanHostType } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { buildExploreFeed, markHostedByViewer, toCardDto } from "../lib/explore/feed";
import { loadExplorePlans, loadPlanDetail, listVenues, loadVenuePage } from "../lib/explore/repository";
import { PLAN_CATEGORIES } from "../lib/explore/types";
import { LAUNCH_CITY } from "../lib/hyderabadAreas";
import { optionalAuth, type AuthedRequest } from "../middleware/auth";
import { myPassFor } from "../lib/passes";
import { AppError } from "../middleware/errorHandler";

export const exploreRouter = Router();
exploreRouter.use(optionalAuth);

const ALL = "all";
/** Treats "", "all" and missing values the same: no filter. */
const optionalEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .trim()
    .optional()
    .transform((v) => (!v || v.toLowerCase() === ALL ? undefined : v))
    .pipe(z.enum(values).optional());

const feedQuery = z.object({
  city: z.string().trim().min(1).max(60).default(LAUNCH_CITY),
  area: z
    .string()
    .trim()
    .max(60)
    .optional()
    .transform((v) => (!v || /^all( areas)?$/i.test(v) ? undefined : v)),
  category: optionalEnum(PLAN_CATEGORIES),
  day: optionalEnum(["today", "next3", "weekend"] as const),
  price: optionalEnum(["free", "under500", "500to1000", "over1000"] as const),
  audience: optionalEnum(Object.values(PlanAudience) as [PlanAudience, ...PlanAudience[]]),
  hostType: optionalEnum(Object.values(PlanHostType) as [PlanHostType, ...PlanHostType[]]),
  q: z
    .string()
    .max(120)
    .optional()
    .transform((v) => v?.trim() || undefined),
});

/** GET /explore — the sectioned discovery feed. */
exploreRouter.get("/cities", (_req, res) => {
  res.json({ ok: true, cities: CITIES });
});

exploreRouter.get("/", async (req, res, next) => {
  try {
    const parsed = feedQuery.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), 400);
    }
    const { city, ...filters } = parsed.data;
    const now = new Date();
    const viewer = (req as AuthedRequest).userId;
    const [plans, hosted, me] = await Promise.all([
      loadExplorePlans(city, now),
      viewer
        ? prisma.meetup.findMany({
            where: { hostUserId: viewer, status: "PUBLISHED", startsAt: { gt: now } },
            select: { id: true },
          })
        : [],
      viewer ? prisma.user.findUnique({ where: { id: viewer }, select: { interests: true, freeTimes: true } }) : null,
    ]);
    const feed = buildExploreFeed(plans, filters, {
      city,
      now,
      interests: categoriesForInterests(me?.interests ?? []),
      freeTimes: (me?.freeTimes ?? []).filter(isFreeTime),
    });
    res.set("Cache-Control", "private, max-age=15");
    res.json(markHostedByViewer(feed, new Set(hosted.map((m) => m.id))));
  } catch (err) {
    next(err);
  }
});

const detailParams = z.object({
  source: z.enum(["table", "meetup"]),
  id: z.string().trim().min(1).max(64),
});

/** GET /explore/plans/:source/:id — card fields plus detail extras. */
exploreRouter.get("/plans/:source/:id", async (req, res, next) => {
  try {
    const parsed = detailParams.safeParse(req.params);
    if (!parsed.success) throw new AppError("Unknown plan", 404);
    const found = await loadPlanDetail(parsed.data.source, parsed.data.id);
    if (!found) throw new AppError("This plan is no longer available", 404);
    const viewer = (req as AuthedRequest).userId;
    const [myPass, hosted] = await Promise.all([
      viewer ? myPassFor(parsed.data.source, parsed.data.id, viewer) : null,
      viewer && parsed.data.source === "meetup"
        ? prisma.meetup.count({ where: { id: parsed.data.id, hostUserId: viewer } })
        : 0,
    ]);
    res.json({ ...toCardDto(found.plan), ...found.extras, myPass, hostedByMe: hosted > 0 });
  } catch (err) {
    next(err);
  }
});

/** GET /explore/venues — the venue directory for Clubs & venues. */
exploreRouter.get("/venues", async (req, res, next) => {
  try {
    const city = typeof req.query.city === "string" && req.query.city.trim() ? req.query.city.trim() : "Hyderabad";
    res.json({ ok: true, venues: await listVenues(city) });
  } catch (err) {
    next(err);
  }
});

/** GET /explore/venues/:id — a venue's public page: about, menus and upcoming plans. */
exploreRouter.get("/venues/:id", async (req, res, next) => {
  try {
    const id = String(req.params.id ?? "").trim();
    if (!id || id.length > 64) throw new AppError("Unknown place", 404);
    const page = await loadVenuePage(id);
    if (!page) throw new AppError("This place isn’t on NYTO right now", 404);
    const viewer = (req as AuthedRequest).userId;
    const meetupIds = page.upcoming.filter((p) => p.source === "meetup").map((p) => p.id);
    const hosted =
      viewer && meetupIds.length
        ? new Set(
            (await prisma.meetup.findMany({ where: { hostUserId: viewer, id: { in: meetupIds } }, select: { id: true } })).map(
              (m) => m.id,
            ),
          )
        : new Set<string>();
    res.json({
      ...page,
      upcoming: page.upcoming.map((p) => ({ ...toCardDto(p), hostedByMe: p.source === "meetup" && hosted.has(p.id) })),
    });
  } catch (err) {
    next(err);
  }
});
