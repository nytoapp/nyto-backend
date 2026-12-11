import { PlanMode } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { PLAN_CATEGORIES } from "../lib/explore/types";
import { cancelHostedPlan, hostProfileFor, publishHostedPlan } from "../lib/hosting/hostPlan";
import { hostCheckIn, hostedPlanDetail, hostOverview } from "../lib/hosting/manage";
import { MAX_LEAD_MS, MIN_LEAD_MS, TIER_LIMITS } from "../lib/hosting/rules";
import { HYDERABAD_AREAS } from "../lib/hyderabadAreas";
import { requireAuth, type AuthedRequest } from "../middleware/auth";
import { validateBody } from "../middleware/validate";

/** "Host a plan": what you may host, publishing and cancelling. */
export const hostRouter = Router();
hostRouter.use(requireAuth);

const planSchema = z
  .object({
    title: z.string().trim().min(4).max(80),
    description: z.string().trim().max(1000).optional().nullable(),
    category: z.enum(PLAN_CATEGORIES),
    mode: z.nativeEnum(PlanMode),
    area: z.enum(HYDERABAD_AREAS),
    venueName: z.string().trim().min(2).max(120),
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date().optional().nullable(),
    spots: z.number().int(),
    price: z.number().int().min(0),
    // An https image, or one of the photos bundled in the app.
    coverImageUrl: z
      .string()
      .max(500)
      .regex(/^(https:\/\/\S+|asset:\/\/explore\/[a-z0-9_]+\.jpg)$/, "Pick a photo for the poster")
      .optional()
      .nullable(),
  })
  .strict();

hostRouter.get("/profile", async (req: AuthedRequest, res, next) => {
  try {
    const profile = await hostProfileFor(req.userId!);
    res.json({
      ok: true,
      ...profile,
      limits: TIER_LIMITS[profile.tier],
      minLeadMinutes: MIN_LEAD_MS / 60_000,
      maxLeadDays: MAX_LEAD_MS / 86_400_000,
      areas: HYDERABAD_AREAS,
      categories: PLAN_CATEGORIES,
    });
  } catch (err) {
    next(err);
  }
});

hostRouter.post("/plans", validateBody(planSchema), async (req: AuthedRequest, res, next) => {
  try {
    const plan = await publishHostedPlan({ userId: req.userId!, input: req.body });
    res.status(201).json({ ok: true, plan });
  } catch (err) {
    next(err);
  }
});

hostRouter.delete("/plans/:id", async (req: AuthedRequest, res, next) => {
  try {
    await cancelHostedPlan({ userId: req.userId!, meetupId: String(req.params.id) });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

hostRouter.get("/overview", async (req: AuthedRequest, res, next) => {
  try {
    res.json({ ok: true, ...(await hostOverview({ userId: req.userId! })) });
  } catch (err) {
    next(err);
  }
});

hostRouter.get("/plans/:id", async (req: AuthedRequest, res, next) => {
  try {
    res.json({ ok: true, ...(await hostedPlanDetail({ userId: req.userId!, meetupId: String(req.params.id) })) });
  } catch (err) {
    next(err);
  }
});

const checkInSchema = z
  .object({
    code: z.string().trim().min(4).max(40).optional(),
    registrationId: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .refine((b) => Boolean(b.code) !== Boolean(b.registrationId), "Send a pass code or a guest, not both");

hostRouter.post("/plans/:id/check-in", validateBody(checkInSchema), async (req: AuthedRequest, res, next) => {
  try {
    res.json({ ok: true, ...(await hostCheckIn({ userId: req.userId!, meetupId: String(req.params.id), ...req.body })) });
  } catch (err) {
    next(err);
  }
});
