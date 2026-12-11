import { Router } from "express";
import { z } from "zod";
import { clubProfile, listClubs, setFollowing } from "../lib/clubs";
import { optionalAuth, requireAuth, type AuthedRequest } from "../middleware/auth";

/** Clubs directory, club pages and following. */
export const clubsRouter = Router();
clubsRouter.use(optionalAuth);

const cityQuery = z.object({ city: z.string().trim().min(1).max(60).optional() });

clubsRouter.get("/", async (req: AuthedRequest, res, next) => {
  try {
    const { city } = cityQuery.parse(req.query);
    res.json({ ok: true, clubs: await listClubs({ city, userId: req.userId }) });
  } catch (err) {
    next(err);
  }
});

clubsRouter.get("/:idOrSlug", async (req: AuthedRequest, res, next) => {
  try {
    res.json({ ok: true, club: await clubProfile({ idOrSlug: String(req.params.idOrSlug), userId: req.userId }) });
  } catch (err) {
    next(err);
  }
});

for (const [method, follow] of [["put", true], ["delete", false]] as const) {
  clubsRouter[method]("/:id/follow", requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      res.json({ ok: true, ...(await setFollowing({ clubId: String(req.params.id), userId: req.userId!, follow })) });
    } catch (err) {
      next(err);
    }
  });
}
