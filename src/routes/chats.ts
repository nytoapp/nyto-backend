import { Router } from "express";
import { z } from "zod";
import { requireAuth, type AuthedRequest } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import {
  listGroupMessages,
  parseGroupKind,
  requireGroupMember,
  sendGroupMessage,
  type GroupRef,
} from "../lib/chats/groupChannels";
import { groupDetail, listGroupsFor } from "../lib/chats/groupDirectory";
import { markRead } from "../lib/chats/readCursors";

/**
 * Chats (redesign): one set of routes for every group chat, tables and
 * meetups alike. The older /chat/tables and /meetups/:id/messages routes stay
 * for app versions already installed.
 */
export const chatsRouter = Router();
chatsRouter.use(requireAuth);

const sendSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  clientMessageId: z.string().trim().min(8).max(64).optional(),
});

const readSchema = z.object({
  /** The newest message time the member has seen; defaults to now. */
  at: z.coerce.date().optional(),
}).default({});

function refFrom(req: AuthedRequest): GroupRef {
  return { kind: parseGroupKind(String(req.params.kind)), id: String(req.params.id) };
}

chatsRouter.get("/groups", async (req: AuthedRequest, res, next) => {
  try {
    res.json({ ok: true, groups: await listGroupsFor(req.userId!) });
  } catch (err) {
    next(err);
  }
});

chatsRouter.get("/groups/:kind/:id", async (req: AuthedRequest, res, next) => {
  try {
    res.json({ ok: true, group: await groupDetail(refFrom(req), req.userId!) });
  } catch (err) {
    next(err);
  }
});

chatsRouter.get("/groups/:kind/:id/messages", async (req: AuthedRequest, res, next) => {
  try {
    const ref = refFrom(req);
    await requireGroupMember(ref, req.userId!);
    const cursor =
      typeof req.query.cursor === "string" && req.query.cursor ? req.query.cursor : undefined;
    const limit = Number(req.query.limit ?? 50) || 50;
    res.json({ ok: true, ...(await listGroupMessages(ref, { cursor, limit })) });
  } catch (err) {
    next(err);
  }
});

chatsRouter.post(
  "/groups/:kind/:id/messages",
  validateBody(sendSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const body = req.body as z.infer<typeof sendSchema>;
      const { message, duplicate } = await sendGroupMessage(refFrom(req), req.userId!, body);
      res.status(duplicate ? 200 : 201).json({ ok: true, message, duplicate });
    } catch (err) {
      next(err);
    }
  },
);

chatsRouter.post(
  "/groups/:kind/:id/read",
  validateBody(readSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const ref = refFrom(req);
      await requireGroupMember(ref, req.userId!);
      const { at } = req.body as z.infer<typeof readSchema>;
      await markRead(req.userId!, ref.kind, ref.id, at ?? new Date());
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  },
);
