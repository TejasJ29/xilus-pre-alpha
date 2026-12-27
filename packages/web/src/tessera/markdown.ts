// Turns what an AI writes into HTML for the chat: headings, lists, code, bold. All text is escaped first and only
// tags from this file are added, so nothing an AI writes can become a part of the page. Links stay plain text.
// @ts-expect-error: a plain JavaScript drawing file
import { escapeHtml as escapeAny } from "./design.js";

const escapeHtml = escapeAny as (text: string) => string;

// Code is taken out before the rest, so that a star in it stays a star.
function inline(text: string): string {
  return text
    .split(/(`[^`\n]+`)/)
    .map((part, at) =>
      at % 2 === 1
        ? `<code>${escapeHtml(part.slice(1, -1))}</code>`
        : escapeHtml(part)
            .replace(/\*\*(?=\S)([^*\n]+)\*\*/g, "<strong>$1</strong>")
            .replace(/(^|[\s(])\*(?=\S)([^*\n]+)\*(?=$|[\s).,;:!?])/g, "$1<em>$2</em>"),
    )
    .join("");
}

const FENCE = /^ {0,3}```/;
const HEADING = /^(#{1,4}) +(.+)$/;
const BULLET = /^ {0,9}[-*•] +(.+)$/;
const NUMBER = /^ {0,9}(\d{1,3})[.)] +(.+)$/;
const QUOTE = /^> ?(.*)$/;
const RULE = /^(?:-{3,}|\*{3,})$/;
const isSpecial = (line: string) =>
  [FENCE, HEADING, BULLET, NUMBER, QUOTE, RULE].some((kind) => kind.test(line)) || line.trim() === "";

export function markdownHtml(text: string): string {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const out: string[] = [];
  let at = 0;
  // All lines from here on that fit, as what the pattern found in them.
  const takeAll = (kind: RegExp): RegExpExecArray[] => {
    const found: RegExpExecArray[] = [];
    for (; at < lines.length; at++) {
      const hit = kind.exec(lines.at(at)!);
      if (hit === null) break;
      found.push(hit);
    }
    return found;
  };
  while (at < lines.length) {
    const line = lines.at(at)!;
    const heading = HEADING.exec(line);
    if (line.trim() === "") at++;
    else if (FENCE.test(line)) {
      const end = lines.findIndex((other, index) => index > at && FENCE.test(other));
      const code = lines.slice(at + 1, end < 0 ? undefined : end).join("\n");
      out.push(
        `<div class="chat-code"><button type="button" data-action="chat-copy">Copy</button><pre tabindex="0"><code>${escapeHtml(code)}</code></pre></div>`,
      );
      at = end < 0 ? lines.length : end + 1;
    } else if (heading !== null) {
      out.push(`<h4>${inline(heading[2]!)}</h4>`);
      at++;
    } else if (RULE.test(line)) {
      out.push("<hr />");
      at++;
    } else if (BULLET.test(line)) {
      out.push(
        `<ul>${takeAll(BULLET)
          .map((hit) => `<li>${inline(hit[1]!)}</li>`)
          .join("")}</ul>`,
      );
    } else if (NUMBER.test(line)) {
      const items = takeAll(NUMBER);
      const first = Number(items[0]![1]);
      out.push(`<ol start="${first}">${items.map((hit) => `<li>${inline(hit[2]!)}</li>`).join("")}</ol>`);
    } else if (QUOTE.test(line)) {
      out.push(
        `<blockquote>${takeAll(QUOTE)
          .map((hit) => inline(hit[1]!))
          .join("<br />")}</blockquote>`,
      );
    } else {
      const start = at++;
      while (at < lines.length && !isSpecial(lines.at(at)!)) at++;
      out.push(`<p>${lines.slice(start, at).map(inline).join("<br />")}</p>`);
    }
  }
  return out.join("");
}
