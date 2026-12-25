import { describe, expect, it } from "vitest";
import { mediaIdOf, mediaRef, sniffMatches } from "./media";

describe("media references", () => {
  it("round-trips an id", () => {
    expect(mediaIdOf(mediaRef("ckabc123def456"))).toBe("ckabc123def456");
  });

  it("rejects anything that is not a media id", () => {
    expect(mediaIdOf("https://x.test/a.jpg")).toBeNull();
    expect(mediaIdOf("media://../etc")).toBeNull();
    expect(mediaIdOf(null)).toBeNull();
  });
});

describe("sniffMatches", () => {
  it("accepts real image headers and rejects mismatches", () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(2)]);
    expect(sniffMatches("image/jpeg", jpeg)).toBe(true);
    expect(sniffMatches("image/png", png)).toBe(true);
    expect(sniffMatches("image/webp", webp)).toBe(true);
    expect(sniffMatches("image/png", jpeg)).toBe(false);
    expect(sniffMatches("image/jpeg", Buffer.from("<svg>"))).toBe(false);
  });
});
