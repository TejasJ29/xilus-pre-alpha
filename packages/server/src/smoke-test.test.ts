import { describe, expect, it } from "vitest";
import { runSmokeTest } from "../scripts/smoke-test.ts";

describe("smoke test", () => {
  // Starts the real app, so it gets a longer limit than a unit test.
  it("starts the real app and it answers", async () => {
    const result = await runSmokeTest();
    expect(result.ok, result.reason).toBe(true);
  }, 40_000);
});
