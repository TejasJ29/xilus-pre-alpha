import { describe, expect, test } from "vitest";
import { checkAllowedFiles } from "./allowed-files.ts";

describe("checkAllowedFiles", () => {
  const allowed = ["packages/core/src/gate/**", "docs/"];

  test("all inside", () => {
    expect(checkAllowedFiles(["packages/core/src/gate/a.ts", "docs/x.md"], allowed)).toEqual({
      ok: true,
      outsideFiles: [],
    });
  });

  test("one outside", () => {
    const result = checkAllowedFiles(["docs/x.md", "package.json"], allowed);
    expect(result.ok).toBe(false);
    expect(result.outsideFiles).toEqual(["package.json"]);
  });

  test("empty allowed list rejects everything", () => {
    expect(checkAllowedFiles(["a.ts"], []).ok).toBe(false);
  });

  test("no changes is not ok", () => {
    const result = checkAllowedFiles([], allowed);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("no changes");
  });

  test("case folding follows the parameter", () => {
    expect(checkAllowedFiles(["DOCS/x.md"], ["docs/"], true).ok).toBe(true);
    expect(checkAllowedFiles(["DOCS/x.md"], ["docs/"], false).ok).toBe(false);
  });

  test.each(["../x", "docs/../../x", "C:/x", "/x", "docs\\a", "docs/a\nb", "docs/a\0b"])(
    "bad path %j fails even if a glob would match",
    (bad) => {
      const result = checkAllowedFiles([bad], ["**", "docs/"]);
      expect(result.ok).toBe(false);
      expect(result.outsideFiles).toEqual([bad]);
    },
  );
});
