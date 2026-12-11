import { Router } from "express";
import { activityFor } from "../lib/activity";
import { requireAuth, type AuthedRequest } from "../middleware/auth";

/** The Explore bell. */
export const activityRouter = Router();
activityRouter.use(requireAuth);

activityRouter.get("/", async (req: AuthedRequest, res, next) => {
  try {
    res.json({ ok: true, items: await activityFor(req.userId!) });
  } catch (err) {
    next(err);
  }
});
