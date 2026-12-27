import { describe, expect, test } from "vitest";
import { markdownHtml } from "./markdown.ts";

describe("what an AI writes", () => {
  test("becomes headings, lists, bold and code", () => {
    expect(markdownHtml("# Plan\nTwo **big** parts:\n- one\n- `two * 2`\n\n3. three\n4) four")).toBe(
      "<h4>Plan</h4><p>Two <strong>big</strong> parts:</p><ul><li>one</li><li><code>two * 2</code></li></ul>" +
        '<ol start="3"><li>three</li><li>four</li></ol>',
    );
    expect(markdownHtml("a\nb\n\nc *d*\n---\n> e")).toBe(
      "<p>a<br />b</p><p>c <em>d</em></p><hr /><blockquote>e</blockquote>",
    );
  });

  test("stays text where it only looks like a tag", () => {
    const evil = '<img src=x onerror="1">';
    for (const text of [
      evil,
      `# ${evil}`,
      `- ${evil}`,
      `**${evil}**`,
      `\`${evil}\``,
      `> ${evil}`,
      `\`\`\`${evil}\n${evil}\n\`\`\``,
    ])
      expect(markdownHtml(text)).not.toContain("<img");
    expect(markdownHtml("[x](javascript:alert(1))")).toBe("<p>[x](javascript:alert(1))</p>");
  });

  test("keeps code as it is, also when its end is missing", () => {
    expect(markdownHtml("```js\n# a\n\n- b")).toContain("<code># a\n\n- b</code>");
    expect(markdownHtml("```\na\n```\nb")).toMatch(/<code>a<\/code>.*<p>b<\/p>$/);
  });

  test("leaves lone marks alone, and ends for any text", () => {
    expect(markdownHtml("2 * 3 * 4 and ** and snake_case")).toBe("<p>2 * 3 * 4 and ** and snake_case</p>");
    expect(markdownHtml("")).toBe("");
    expect(markdownHtml("#nothing\n-x\n1.y")).toBe("<p>#nothing<br />-x<br />1.y</p>");
  });
});
