import { Router } from "express";
import rateLimit from "express-rate-limit";
import { WebsiteApplicantRole } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import { validateBody } from "../middleware/validate";

export const websiteApplicationsRouter = Router();

/** Public form: keep scripted spam out without bothering real people. */
const applyLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: env.NODE_ENV === "production" ? 8 : 500,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: () => env.NODE_ENV === "test",
  message: { error: "Too many applications from here. Try again in an hour." },
});

const text = (max: number) => z.string().trim().max(max);

/** Indian mobile, with or without +91 and spaces. Stored as +91XXXXXXXXXX. */
const phone = z
  .string()
  .transform((v) => v.replace(/[\s-]/g, "").replace(/^(\+?91)?/, ""))
  .refine((v) => /^[6-9]\d{9}$/.test(v), "Enter a valid 10-digit Indian mobile number")
  .transform((v) => `+91${v}`);

export const applySchema = z
  .object({
    role: z.nativeEnum(WebsiteApplicantRole),
    name: text(80).min(2, "Tell us your name"),
    phone,
    email: z.union([z.string().trim().email("Enter a valid email").max(120), z.literal("")]).optional(),
    area: text(80).optional(),
    organisation: text(120).optional(),
    instagram: text(60).optional(),
    message: text(800).optional(),
    details: z.record(z.string().max(40), z.union([z.string().max(300), z.number(), z.boolean()])).optional(),
    whatsappConsent: z.boolean().default(false),
    source: text(60).optional(),
    /** Honeypot: real people never see or fill this field. */
    website: z.string().max(0).optional(),
  })
  .strict();

/** Website Founding Circle application. Anonymous, reviewed by hand. */
websiteApplicationsRouter.post("/", applyLimiter, validateBody(applySchema), async (req, res, next) => {
  try {
    const body = req.body as z.infer<typeof applySchema>;
    // One open application per number and role: a resubmit updates it.
    const existing = await prisma.websiteApplication.findFirst({
      where: { phone: body.phone, role: body.role, status: "NEW" },
      select: { id: true },
    });
    const data = {
      role: body.role,
      name: body.name,
      phone: body.phone,
      email: body.email || null,
      area: body.area || null,
      organisation: body.organisation || null,
      instagram: body.instagram?.replace(/^@/, "") || null,
      message: body.message || null,
      details: body.details ?? undefined,
      whatsappConsent: body.whatsappConsent,
      source: body.source || null,
    };
    const saved = existing
      ? await prisma.websiteApplication.update({ where: { id: existing.id }, data })
      : await prisma.websiteApplication.create({ data });
    res.status(existing ? 200 : 201).json({ ok: true, id: saved.id, updated: Boolean(existing) });
  } catch (err) {
    next(err);
  }
});
