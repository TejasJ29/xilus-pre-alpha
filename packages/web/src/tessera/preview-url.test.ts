import { expect, test } from "vitest";
import { isPreviewUrl } from "./preview-url.ts";

const host = `${"0a".repeat(24)}.localhost:51234`;

test.each([
  [`http://${host}/index.html`, true],
  [`http://${host}/public/my%20page.html`, true],
  [`https://${host}/`, false],
  [`http://${host}@evil.example/`, false],
  [`http://${host}.evil.example/`, false],
  ["http://127.0.0.1:4317/", false],
  ["http://localhost:4317/", false],
  ["javascript:alert(1)//.localhost:1/", false],
  [`http://${host}/"><script>`, false],
])("only the address of a preview goes into the frame: %s", (url, expected) => {
  expect(isPreviewUrl(url)).toBe(expected);
});
