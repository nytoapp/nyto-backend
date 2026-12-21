/**
 * Onboarding profile answers over HTTP: what PATCH /auth/me accepts and what
 * the member gets back. Real PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthProvider } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { issueSession } from "../lib/tokens";
import { api, withTestServer, type Json } from "../test/httpHarness";

async function dbReachable(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

describe("Profile API — onboarding intents", () => {
  const stamp = Date.now();
  let reachable = false;
  let userId = "";
  let token = "";

  beforeAll(async () => {
    reachable = await dbReachable();
    if (!reachable) return;
    const user = await prisma.user.create({
      data: { email: `profile-${stamp}@nyto.test`, authProvider: AuthProvider.EMAIL, firstName: "Ira" },
    });
    userId = user.id;
    token = (await issueSession(userId, { userAgent: "api-test" })).accessToken;
  });

  afterAll(async () => {
    if (reachable && userId) await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("saves the chosen intents, de-duplicated, and returns them", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "PATCH", "/auth/me", token, { intents: ["discover", "host", "discover"] });
      expect(res.status).toBe(200);
      expect((res.json.user as Json).intents).toEqual(["discover", "host"]);
    });
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { intents: true } });
    expect(stored.intents).toEqual(["discover", "host"]);
  });

  it("rejects an intent the app doesn't offer", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "PATCH", "/auth/me", token, { intents: ["date"] });
      expect(res.status).toBe(400);
    });
  });

  it("leaves intents untouched when a later step saves something else", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "PATCH", "/auth/me", token, { socialEnergy: "ambiverted" });
      expect(res.status).toBe(200);
      expect((res.json.user as Json).intents).toEqual(["discover", "host"]);
    });
  });

  it("saves when the member is usually free, de-duplicated", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "PATCH", "/auth/me", token, { freeTimes: ["weekend", "morning", "weekend"] });
      expect(res.status).toBe(200);
      expect((res.json.user as Json).freeTimes).toEqual(["weekend", "morning"]);
    });
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { freeTimes: true } });
    expect(stored.freeTimes).toEqual(["weekend", "morning"]);
  });

  it("rejects a free time the app doesn't offer", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "PATCH", "/auth/me", token, { freeTimes: ["night"] });
      expect(res.status).toBe(400);
    });
  });
});
