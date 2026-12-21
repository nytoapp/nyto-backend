import { Router } from "express";
import { requireAuth, type AuthedRequest } from "../middleware/auth";
import { expireStalePendingHolds } from "../lib/expireStalePendingHolds";
import { listPasses, profileStats } from "../lib/passes";
import { loadPassport } from "../lib/passport";

/** Passes tab and profile stats (redesign). */
export const passesRouter = Router();
passesRouter.use(requireAuth);

passesRouter.get("/", async (req: AuthedRequest, res, next) => {
  try {
    await expireStalePendingHolds({ userId: req.userId });
    res.json({ ok: true, ...(await listPasses(req.userId!)) });
  } catch (err) {
    next(err);
  }
});

passesRouter.get("/stats", async (req: AuthedRequest, res, next) => {
  try {
    res.json({ ok: true, stats: await profileStats(req.userId!) });
  } catch (err) {
    next(err);
  }
});

/** The member's plan passport: stamps, places, people met (counts only). */
passesRouter.get("/passport", async (req: AuthedRequest, res, next) => {
  try {
    res.set("Cache-Control", "private, max-age=30");
    res.json({ ok: true, passport: await loadPassport(req.userId!) });
  } catch (err) {
    next(err);
  }
});
