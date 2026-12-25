import { Router } from "express";
import { cinemasNear } from "../lib/movies/cinemas";
import { nowShowing } from "../lib/movies/nowShowing";

export const moviesRouter = Router();

/** Films in cinemas now. `available: false` means type the film instead. */
moviesRouter.get("/now-showing", async (_req, res, next) => {
  try {
    const films = await nowShowing();
    res.json({ ok: true, available: films.length > 0, films });
  } catch (e) {
    next(e);
  }
});

/** Hyderabad cinemas, nearest first when ?lat=&lng= are sent. */
moviesRouter.get("/cinemas", (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const from = Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) ? { lat, lng } : null;
  res.json({ ok: true, cinemas: cinemasNear(from) });
});
