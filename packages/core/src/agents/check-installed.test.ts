import { describe, expect, it } from "vitest";
import { runBriefly, versionIn } from "./check-installed.ts";

const node = (script: string) => runBriefly(process.execPath, ["-e", script]);

describe("runBriefly", () => {
  it("keeps only the start of a very long answer", async () => {
    const run = await node("process.stdout.write('x'.repeat(1024 * 1024))");
    expect(run).toMatchObject({ kind: "ended", code: 0 });
    expect(run.kind === "ended" && run.output.length).toBe(16 * 1024);
  });

  it("gives the exit code", async () => {
    expect(await node("process.exit(3)")).toMatchObject({ kind: "ended", code: 3 });
    expect(await runBriefly("no-such-program-xyz", [])).toEqual({ kind: "not_installed" });
  });
});

describe("versionIn", () => {
  it("takes a plain version number and nothing around it", () => {
    expect(versionIn("2.1.358 (Claude Code)")).toBe("2.1.358");
    expect(versionIn("tool v0.5.12-beta+/home/me")).toBe("0.5.12");
    expect(versionIn("Version 1.2.3.")).toBe("1.2.3");
    for (const none of ["", "10.0.0.1", "1.2", "123456.1.1", "me@example.com"]) {
      expect(versionIn(none)).toBeNull();
    }
  });
});
