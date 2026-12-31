/**
 * Website Founding Circle form: public, validated, de-duplicated per number
 * and role, and closed to bots via the honeypot.
 */
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../lib/prisma";
import { api, withTestServer } from "../test/httpHarness";

const PHONE = "9876500077";

afterAll(async () => {
  await prisma.websiteApplication.deleteMany({ where: { phone: `+91${PHONE}` } });
});

describe("POST /website/applications", () => {
  it("saves an application without an account and normalises the phone", async () => {
    await withTestServer(async (base) => {
      const res = await api(base, "POST", "/website/applications", undefined, {
        role: "VENUE",
        name: "Asha Rao",
        phone: `+91 ${PHONE}`,
        organisation: "Terrace Cafe",
        instagram: "@terracecafe",
        details: { capacity: "20-40" },
        whatsappConsent: true,
      });
      expect(res.status).toBe(201);
      const row = await prisma.websiteApplication.findFirst({ where: { phone: `+91${PHONE}`, role: "VENUE" } });
      expect(row?.instagram).toBe("terracecafe");
      expect(row?.whatsappConsent).toBe(true);
    });
  });

  it("updates the open application instead of duplicating it", async () => {
    await withTestServer(async (base) => {
      const res = await api(base, "POST", "/website/applications", undefined, {
        role: "VENUE",
        name: "Asha Rao",
        phone: PHONE,
        message: "Quiet weekday afternoons",
      });
      expect(res.status).toBe(200);
      expect(await prisma.websiteApplication.count({ where: { phone: `+91${PHONE}`, role: "VENUE" } })).toBe(1);
    });
  });

  it("rejects a bad number and a filled honeypot", async () => {
    await withTestServer(async (base) => {
      expect((await api(base, "POST", "/website/applications", undefined, { role: "GUEST", name: "Bo", phone: "12345" })).status).toBe(400);
      expect(
        (await api(base, "POST", "/website/applications", undefined, { role: "GUEST", name: "Bot", phone: PHONE, website: "x" })).status,
      ).toBe(400);
    });
  });
});
