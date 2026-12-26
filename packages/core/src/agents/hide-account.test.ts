import { homedir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { hideAccount } from "./hide-account.ts";

it("takes out who the user is, and leaves what went wrong", () => {
  const id = "0a1b2c3d-0a1b-4c3d-8e9f-0a1b2c3d4e5f";
  for (const [text, shown] of [
    [
      "Usage limit for somebody@example.com (org-abc) in /home/somebody/.codex",
      "Usage limit for [e-mail] ([id]) in [home]/.codex",
    ],
    ["<Größe.x+y@post.example>: no", "<[e-mail]>: no"],
    [`account ${id}, user-A1b2C3, proj_9x, workspace-77`, "account [id], [id], [id], [id]"],
    ["C:\\Users\\First Last\\.codex\\x and /Users/me/x", "[home]\\.codex\\x and [home]/x"],
    ['{"file":"C:\\\\Users\\\\Me\\\\x"}', '{"file":"[home]\\\\x"}'],
    [join(homedir(), "x"), join("[home]", "x")],
    [
      "stream error: user-friendly text, project-wide, 429 at 12:30",
      "stream error: user-friendly text, project-wide, 429 at 12:30",
    ],
  ] as const) {
    expect(hideAccount(text)).toBe(shown);
  }
});

it("stays quick with a long text", () => {
  const start = performance.now();
  for (const piece of ["a", "a@", "org-", "user-a", "/home/", "C:\\Users\\", "0a1b2c3d-", "@", "a."]) {
    hideAccount(piece.repeat(100_000));
  }
  expect(performance.now() - start).toBeLessThan(3000);
});
