import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { env } from "./config/env";
import { healthRouter } from "./routes/health";
import { authRouter } from "./routes/auth";
import { tablesRouter } from "./routes/tables";
import { bookingsRouter } from "./routes/bookings";
import { razorpayWebhookRouter } from "./routes/razorpayWebhook";
import { verificationRouter } from "./routes/verification";
import { chatRouter } from "./routes/chat";
import { directRouter } from "./routes/direct";
import { chatsRouter } from "./routes/chats";
import { passesRouter } from "./routes/passes";
import { clubsRouter } from "./routes/clubs";
import { sparesRouter } from "./routes/spares";
import { mediaRouter } from "./routes/media";
import { moviesRouter } from "./routes/movies";
import { hostRouter } from "./routes/host";
import { activityRouter } from "./routes/activity";
import { adminRouter } from "./routes/admin";
import { venueRouter } from "./routes/venuePortal";
import { locationsRouter } from "./routes/locations";
import { hostApplicationsRouter } from "./routes/hostApplications";
import { websiteApplicationsRouter } from "./routes/websiteApplications";
import { supportRouter } from "./routes/support";
import { meetupsRouter } from "./routes/meetups";
import { exploreRouter } from "./routes/explore";
import { adminMeetupsRouter } from "./routes/adminMeetups";
import { errorHandler } from "./middleware/errorHandler";
import { notFound } from "./middleware/notFound";

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN === "*" ? true : env.CORS_ORIGIN }));
  // Webhook needs the raw body for HMAC verification.
  app.use(
    "/bookings/razorpay/webhook",
    express.json({
      limit: "2mb",
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody =
          buf.toString("utf8");
      },
    }),
    razorpayWebhookRouter,
  );
  app.use(express.json({ limit: "2mb" }));
  app.use(morgan(env.NODE_ENV === "production" ? "combined" : "dev"));

  // Rate limiters key on client IP, so the proxy chain must be trusted.
  app.set("trust proxy", 1);

  app.use("/health", healthRouter);
  app.use("/auth", authRouter);
  app.use("/tables", tablesRouter);
  app.use("/bookings", bookingsRouter);
  app.use("/verification", verificationRouter);
  app.use("/chat", chatRouter);
  app.use("/chat", directRouter);
  app.use("/chats", chatsRouter);
  app.use("/passes", passesRouter);
  app.use("/clubs", clubsRouter);
  app.use("/spares", sparesRouter);
  app.use("/media", mediaRouter);
  app.use("/movies", moviesRouter);
  app.use("/host", hostRouter);
  app.use("/activity", activityRouter);
  app.use("/admin", adminRouter);
  app.use("/admin", adminMeetupsRouter);
  app.use("/meetups", meetupsRouter);
  app.use("/explore", exploreRouter);
  app.use("/venue", venueRouter);
  app.use("/locations", locationsRouter);
  app.use("/host-applications", hostApplicationsRouter);
  app.use("/website/applications", websiteApplicationsRouter);
  app.use("/support", supportRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
