import { expect, it } from "vitest";
import { jsonData, textData, wordsData } from "./prompt-data.ts";

it.each([
  ["@src/x", "@ src/x"],
  ["see @~/.ssh/id and (@/etc/passwd)", "see @ ~/.ssh/id and (@ /etc/passwd)"],
  ['@"a b"', '@ "a b"'],
  ["+@Component()", "+@ Component()"],
  ["@@/etc/passwd", "@ @ /etc/passwd"],
  // Left as they are.
  ["me@example.com", "me@example.com"],
  ["npm i pkg@1.2 node_modules/@types/node", "npm i pkg@1.2 node_modules/@types/node"],
  ["@@ -1,2 +1,3 @@ fn()", "@@ -1,2 +1,3 @@ fn()"],
  ["a @ b @", "a @ b @"],
])("%s becomes %s", (text, safe) => expect(textData(text)).toBe(safe));

it("JSON keeps the at sign readable for the agent, and words lose it", () => {
  expect(jsonData({ a: "@x" })).not.toContain("@");
  expect(JSON.parse(jsonData({ a: "@x\n" }))).toEqual({ a: "@x\n" });
  expect(wordsData("@x me@y")).toBe("(at)x me(at)y");
});
