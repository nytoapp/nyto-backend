import { Router, type Response, type NextFunction } from "express";
import { z } from "zod";
import { requireAuth, type AuthedRequest } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { prisma } from "../lib/prisma";
import { MEDIA_TYPES, storeMedia } from "../lib/media/media";

export const mediaRouter = Router();

const uploadSchema = z.object({
  mime: z.enum(MEDIA_TYPES),
  data: z.string().min(16).max(2_100_000),
});

/** Upload one photo. Answers with the media:// reference to save elsewhere. */
mediaRouter.post("/", requireAuth, async (req: AuthedRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = uploadSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError("Send a JPEG, PNG or WebP photo.", 400);
    const url = await storeMedia(req.userId!, parsed.data.mime, parsed.data.data);
    res.status(201).json({ url });
  } catch (e) {
    next(e);
  }
});

/** Serve a photo. Public, like any image on a plan card; ids are unguessable. */
mediaRouter.get("/:id", async (req, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    if (!/^[a-z0-9]{10,40}$/.test(id)) throw new AppError("Photo not found.", 404);
    const row = await prisma.media.findUnique({ where: { id }, select: { mime: true, data: true } });
    if (!row) throw new AppError("Photo not found.", 404);
    res.setHeader("Content-Type", row.mime);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(Buffer.from(row.data));
  } catch (e) {
    next(e);
  }
});
