import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/**/*.test.{ts,tsx}"],
    // Many tests start git and Node, and starting a program is slow on Windows: 5 seconds is too short.
    testTimeout: 30_000,
  },
});
