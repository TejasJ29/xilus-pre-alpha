import { expect, test } from "vitest";
import { previewFrom, previewVersion } from "./preview.ts";
import { aFinal, aRun } from "./test-plans.ts";

test("there is something to show once all steps are together", () => {
  expect(previewVersion(undefined)).toBeNull();
  expect(previewVersion(aRun([], aFinal("not_finished", { planTip: "a" })))).toBeNull();
  expect(previewVersion(aRun([], aFinal("needs_check", { planTip: "a" })))).toBe("a");
  expect(previewVersion(aRun([], aFinal("merged", { planTip: "a", candidate: "b" })))).toBe("b");
});

test("only the address of a preview is ever put in the frame", () => {
  const url = `http://${"ab".repeat(24)}.localhost:4000/index.html`;
  expect(previewFrom({ ok: true, data: { url, note: "n" } }, "v")).toEqual({
    ...{ status: "open", url, note: "n", version: "v" },
  });
  for (const bad of ["https://example.com/", "javascript:alert(1)", "http://localhost:4000/", 7, undefined]) {
    expect(previewFrom({ ok: true, data: { url: bad } }, "v").status).toBe("problem");
  }
});

test("a refusal is shown in the server's words", () => {
  const refused = previewFrom({ ok: false, status: 409, error: "There is no web page in this plan." }, "v");
  expect(refused).toEqual({ status: "problem", text: "There is no web page in this plan." });
});
