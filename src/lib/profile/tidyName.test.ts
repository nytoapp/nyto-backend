import { describe, expect, it } from "vitest";
import { tidyName } from "./tidyName";

describe("tidyName", () => {
  it("capitalises names typed in lower case", () => {
    expect(tidyName("sai")).toBe("Sai");
    expect(tidyName("  mary   ann ")).toBe("Mary Ann");
  });
  it("keeps a person's own capitals", () => {
    expect(tidyName("deVries")).toBe("deVries");
    expect(tidyName("McKay")).toBe("McKay");
  });
});
