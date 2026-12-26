import { describe, expect, test } from "vitest";
// @ts-expect-error: a plain JavaScript drawing file
import { notSecretPanel } from "./not-secret-panel.js";
import { notSecretBody, notSecretView, type Secrets } from "./not-secret.ts";

const found = (change: Partial<Secrets> = {}): Secrets => ({
  ...{ id: 7, places: [{ file: "src/a.ts", line: 3 }], more: 0, canAllow: true, folder: "/work/t1" },
  ...change,
});
const button = (op: string, label: string) => `<button data-op="${op}">${label}</button>`;
const draw = (secrets: Secrets) => notSecretPanel({ secrets }, button);

describe("not a secret", () => {
  test("sends exactly the id of the finding", () => {
    expect(notSecretBody(found())).toEqual({ finding: 7 });
    expect(notSecretBody(found({ canAllow: false }))).toBeNull();
  });

  test("lists places, how many more, and the folder", () => {
    const panel = draw(found({ more: 4 }));
    expect(panel.title).toBe("Is this really a secret?");
    expect(panel.body).toContain("src/a.ts, line 3");
    expect(panel.body).toContain("and 4 more places");
    expect(panel.body).toContain("/work/t1");
    expect(panel.body).toContain("also in places not listed. Then the normal checks run.");
    expect(panel.close).toBe("Close");
    expect(panel.buttons).toContain("It is not a secret");
  });

  test("offers no such button when there are too many", () => {
    const panel = draw(found({ canAllow: false }));
    expect(panel.buttons).toBe("");
    expect(panel.body).toContain("There are too many to be a false alarm.");
    expect(panel.body).not.toContain("If you say it is not a secret");
  });

  test("never draws a value, even if one were sent", () => {
    const leaky = {
      ...found(),
      value: "sk-LEAK",
      places: [{ file: "a", line: 1, value: "sk-LEAK", text: "sk-LEAK" }],
    };
    expect(JSON.stringify(notSecretView(leaky))).not.toContain("LEAK");
    expect(JSON.stringify(draw(leaky))).not.toContain("LEAK");
  });

  test("escapes odd file names and folders", () => {
    const panel = draw(
      found({ places: [{ file: `<img src=x onerror="a()">&'.ts`, line: 1 }], folder: "<b>" }),
    );
    expect(panel.body).not.toContain("<img");
    expect(panel.body).not.toContain("<b>");
    expect(panel.body).toContain("&lt;img src=x onerror=&quot;a()&quot;&gt;&amp;&#39;.ts");
  });
});
