import { expect, test } from "vitest";
import { APPROVAL_CHOICES, readApproval } from "./approval.ts";

test("only the two known answers count, anything else is no choice", () => {
  for (const { mode } of APPROVAL_CHOICES) expect(readApproval({ mode })).toBe(mode);
  for (const odd of [{ mode: null }, { mode: "always" }, {}, null, "auto"])
    expect(readApproval(odd)).toBeNull();
});
