import { Router } from "express";
import {
  MeetupKind,
  MeetupRegistrationStatus,
  MeetupStatus,
  UserRole,
} from "@prisma/client";
import { z } from "zod";
import { meetupMoney, seatsHoldingMeetup } from "../lib/meetupLifecycle";
import { prisma } from "../lib/prisma";
import { requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";

export const adminMeetupsRouter = Router();
adminMeetupsRouter.use(requireAuth, requireRoles(UserRole.ADMIN));

const groupSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9-]+$/, "slug must be lowercase letters, numbers, hyphens"),
  description: z.string().trim().max(2000).optional(),
  interests: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  isActive: z.boolean().optional(),
});

const meetupSchema = z.object({
  groupId: z.string().min(1),
  kind: z.enum(["FREE", "PAID"]),
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(4000).optional(),
  category: z.string().trim().max(80).optional(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime().optional().nullable(),
  capacity: z.number().int().min(2).max(500).optional(),
  publicLocation: z.string().trim().min(2).max(200),
  exactLocation: z.string().trim().max(300).optional().nullable(),
  venueId: z.string().min(1).optional().nullable(),
  hostUserId: z.string().min(1).optional().nullable(),
  hostLabel: z.string().trim().max(120).optional().nullable(),
  ticketAmount: z.number().int().min(0).optional(),
});

adminMeetupsRouter.get("/meetup-groups", async (_req, res, next) => {
  try {
    const groups = await prisma.meetupGroup.findMany({
      orderBy: { name: "asc" },
      include: {
        _count: { select: { members: true, meetups: true } },
      },
    });
    res.json({ ok: true, groups });
  } catch (err) {
    next(err);
  }
});

adminMeetupsRouter.post(
  "/meetup-groups",
  validateBody(groupSchema),
  async (req, res, next) => {
    try {
      const body = req.body as z.infer<typeof groupSchema>;
      const group = await prisma.meetupGroup.create({
        data: {
          name: body.name,
          slug: body.slug,
          description: body.description,
          interests: body.interests ?? [],
          city: body.city ?? "Hyderabad",
          isActive: body.isActive ?? true,
        },
      });
      res.status(201).json({ ok: true, group });
    } catch (err) {
      next(err);
    }
  },
);

adminMeetupsRouter.patch(
  "/meetup-groups/:id",
  validateBody(groupSchema.partial()),
  async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const body = req.body as z.infer<typeof groupSchema>;
      const group = await prisma.meetupGroup.update({
        where: { id },
        data: {
          name: body.name,
          slug: body.slug,
          description: body.description,
          interests: body.interests,
          city: body.city,
          isActive: body.isActive,
        },
      });
      res.json({ ok: true, group });
    } catch (err) {
      next(err);
    }
  },
);

adminMeetupsRouter.get("/meetups", async (req, res, next) => {
  try {
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const kind = typeof req.query.kind === "string" ? req.query.kind : undefined;
    const meetups = await prisma.meetup.findMany({
      where: {
        ...(status ? { status: status as MeetupStatus } : {}),
        ...(kind === "FREE" || kind === "PAID" ? { kind: kind as MeetupKind } : {}),
      },
      orderBy: { startsAt: "desc" },
      include: {
        group: { select: { id: true, name: true, slug: true } },
        venue: { select: { id: true, name: true, area: true, city: true } },
        registrations: {
          where: {
            status: {
              in: [
                MeetupRegistrationStatus.PENDING_PAYMENT,
                MeetupRegistrationStatus.CONFIRMED,
                MeetupRegistrationStatus.ATTENDED,
              ],
            },
          },
          select: { status: true, seats: true },
        },
      },
      take: 200,
    });
    res.json({
      ok: true,
      meetups: meetups.map((m) => ({
        ...m,
        seatsTaken: seatsHoldingMeetup(m.registrations),
        pricing: meetupMoney(m.ticketAmount, 1),
        registrations: undefined,
      })),
    });
  } catch (err) {
    next(err);
  }
});

adminMeetupsRouter.get("/meetups/:id", async (req, res, next) => {
  try {
    const meetup = await prisma.meetup.findUnique({
      where: { id: String(req.params.id) },
      include: {
        group: true,
        venue: true,
        registrations: {
          include: {
            user: {
              select: {
                id: true,
                firstName: true,
                fullName: true,
                phone: true,
                email: true,
              },
            },
            payment: true,
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (!meetup) throw new AppError("Meetup not found", 404);
    res.json({
      ok: true,
      meetup: {
        ...meetup,
        seatsTaken: seatsHoldingMeetup(meetup.registrations),
        pricing: meetupMoney(meetup.ticketAmount, 1),
      },
    });
  } catch (err) {
    next(err);
  }
});

adminMeetupsRouter.post(
  "/meetups",
  validateBody(meetupSchema),
  async (req, res, next) => {
    try {
      const body = req.body as z.infer<typeof meetupSchema>;
      if (body.kind === "PAID" && (body.ticketAmount ?? 0) <= 0) {
        throw new AppError("Paid meetups need ticketAmount > 0");
      }
      if (body.kind === "FREE") body.ticketAmount = 0;
      const meetup = await prisma.meetup.create({
        data: {
          groupId: body.groupId,
          kind: body.kind as MeetupKind,
          title: body.title,
          description: body.description,
          category: body.category,
          startsAt: new Date(body.startsAt),
          endsAt: body.endsAt ? new Date(body.endsAt) : null,
          capacity: body.capacity ?? 30,
          publicLocation: body.publicLocation,
          exactLocation: body.exactLocation ?? null,
          venueId: body.venueId ?? null,
          hostUserId: body.hostUserId ?? null,
          hostLabel: body.hostLabel ?? null,
          ticketAmount: body.ticketAmount ?? 0,
          status: MeetupStatus.DRAFT,
        },
      });
      res.status(201).json({ ok: true, meetup });
    } catch (err) {
      next(err);
    }
  },
);

adminMeetupsRouter.patch(
  "/meetups/:id",
  validateBody(meetupSchema.partial()),
  async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const body = req.body as Partial<z.infer<typeof meetupSchema>>;
      const existing = await prisma.meetup.findUnique({ where: { id } });
      if (!existing) throw new AppError("Meetup not found", 404);

      const kind = (body.kind as MeetupKind | undefined) ?? existing.kind;
      const ticketAmount =
        kind === MeetupKind.FREE
          ? 0
          : (body.ticketAmount ?? existing.ticketAmount);
      if (kind === MeetupKind.PAID && ticketAmount <= 0) {
        throw new AppError("Paid meetups need ticketAmount > 0");
      }

      const meetup = await prisma.meetup.update({
        where: { id },
        data: {
          groupId: body.groupId,
          kind,
          title: body.title,
          description: body.description,
          category: body.category,
          startsAt: body.startsAt ? new Date(body.startsAt) : undefined,
          endsAt:
            body.endsAt === undefined
              ? undefined
              : body.endsAt
                ? new Date(body.endsAt)
                : null,
          capacity: body.capacity,
          publicLocation: body.publicLocation,
          exactLocation: body.exactLocation,
          venueId: body.venueId,
          hostUserId: body.hostUserId,
          hostLabel: body.hostLabel,
          ticketAmount,
        },
      });
      res.json({ ok: true, meetup });
    } catch (err) {
      next(err);
    }
  },
);

adminMeetupsRouter.post("/meetups/:id/publish", async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.meetup.findUnique({ where: { id } });
    if (!existing) throw new AppError("Meetup not found", 404);
    if (!existing.exactLocation) {
      throw new AppError("Set exactLocation before publishing");
    }
    if (existing.kind === MeetupKind.PAID && existing.ticketAmount <= 0) {
      throw new AppError("Paid meetup needs a ticket amount");
    }
    const meetup = await prisma.meetup.update({
      where: { id },
      data: { status: MeetupStatus.PUBLISHED },
    });
    res.json({ ok: true, meetup });
  } catch (err) {
    next(err);
  }
});

adminMeetupsRouter.post("/meetups/:id/unpublish", async (req, res, next) => {
  try {
    const meetup = await prisma.meetup.update({
      where: { id: String(req.params.id) },
      data: { status: MeetupStatus.UNPUBLISHED },
    });
    res.json({ ok: true, meetup });
  } catch (err) {
    next(err);
  }
});

adminMeetupsRouter.get(
  "/meetups/:id/registrations",
  async (req, res, next) => {
    try {
      const registrations = await prisma.meetupRegistration.findMany({
        where: { meetupId: String(req.params.id) },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              fullName: true,
              phone: true,
              email: true,
            },
          },
          payment: true,
        },
        orderBy: { createdAt: "asc" },
      });
      res.json({ ok: true, registrations });
    } catch (err) {
      next(err);
    }
  },
);

