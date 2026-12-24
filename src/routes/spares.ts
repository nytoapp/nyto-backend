import { Router, type Response, type NextFunction } from "express";
import { SpareKind } from "@prisma/client";
import { z } from "zod";
import { optionalAuth, requireAuth, type AuthedRequest } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import {
  cancelSpare,
  claimSpare,
  createSpare,
  createSpareSchema,
  getSpare,
  listSpares,
  mySpares,
  reportSpare,
  resolveMapsLink,
  spareTicket,
  unclaimSpare,
  type Point,
} from "../lib/spares";

/** Spare spots: browse as a guest; post, claim and report signed in. */
export const sparesRouter = Router();

type Handler = (req: AuthedRequest, res: Response) => Promise<unknown>;
const wrap = (fn: Handler) => (req: AuthedRequest, res: Response, next: NextFunction) => {
  fn(req, res).catch(next);
};

function pointFromQuery(q: Record<string, unknown>): Point | null {
  const lat = Number(q.lat);
  const lng = Number(q.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (q.lat === undefined || q.lng === undefined) return null;
  return { lat, lng };
}

const kindSchema = z.nativeEnum(SpareKind).optional();

sparesRouter.get(
  "/",
  optionalAuth,
  wrap(async (req, res) => {
    const kind = kindSchema.safeParse(req.query.kind || undefined);
    if (!kind.success) throw new AppError("Unknown kind.");
    const spares = await listSpares({ viewerId: req.userId, from: pointFromQuery(req.query), kind: kind.data });
    res.json({ ok: true, spares });
  }),
);

sparesRouter.get(
  "/mine",
  requireAuth,
  wrap(async (req, res) => {
    res.json({ ok: true, ...(await mySpares(req.userId!)) });
  }),
);

sparesRouter.post(
  "/resolve-link",
  requireAuth,
  wrap(async (req, res) => {
    const url = z.object({ url: z.string().min(8).max(2000) }).safeParse(req.body);
    if (!url.success) throw new AppError("Paste a Google Maps link.");
    res.json({ ok: true, point: await resolveMapsLink(url.data.url) });
  }),
);

sparesRouter.post(
  "/",
  requireAuth,
  wrap(async (req, res) => {
    const input = createSpareSchema.safeParse(req.body);
    if (!input.success) {
      const issue = input.error.issues[0];
      throw new AppError(`Check ${issue?.path.join(".") || "the details"}: ${issue?.message ?? "invalid"}.`);
    }
    res.status(201).json({ ok: true, spare: await createSpare(req.userId!, input.data) });
  }),
);

sparesRouter.get(
  "/:id",
  optionalAuth,
  wrap(async (req, res) => {
    res.json({ ok: true, spare: await getSpare(String(req.params.id), req.userId, pointFromQuery(req.query)) });
  }),
);

sparesRouter.post(
  "/:id/claim",
  requireAuth,
  wrap(async (req, res) => {
    const count = Number(req.body?.count ?? 1);
    res.json({ ok: true, spare: await claimSpare(String(req.params.id), req.userId!, count) });
  }),
);

sparesRouter.delete(
  "/:id/claim",
  requireAuth,
  wrap(async (req, res) => {
    res.json({ ok: true, spare: await unclaimSpare(String(req.params.id), req.userId!) });
  }),
);

sparesRouter.delete(
  "/:id",
  requireAuth,
  wrap(async (req, res) => {
    res.json({ ok: true, spare: await cancelSpare(String(req.params.id), req.userId!) });
  }),
);

sparesRouter.get(
  "/:id/ticket",
  requireAuth,
  wrap(async (req, res) => {
    const t = await spareTicket(String(req.params.id), req.userId!);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ ok: true, mime: t.mime, data: t.data.toString("base64") });
  }),
);

sparesRouter.post(
  "/:id/report",
  requireAuth,
  wrap(async (req, res) => {
    const body = z.object({ reason: z.string().trim().min(3).max(300) }).safeParse(req.body);
    if (!body.success) throw new AppError("Tell us briefly what's wrong.");
    await reportSpare(String(req.params.id), req.userId!, body.data.reason);
    res.json({ ok: true });
  }),
);
