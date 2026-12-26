// A tool's own messages can name the user's account: "Usage limit for me@example.com (org-abc)", or a file in
// their home folder. The log keeps what went wrong, without that.
// Every pattern has a limit for each part, so a long text stays quick (see runner/redact.ts).
import { homedir } from "node:os";

const PATTERNS: [RegExp, string][] = [
  [/(?<![\p{L}\p{N}.%+-])[\p{L}\p{N}_.%+-]{1,64}@[\p{L}\p{N}.-]{1,250}/gu, "[e-mail]"],
  [/(?<![0-9a-f])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9a-f])/gi, "[id]"],
  [/(?<![\w-])org(?:anization)?[-_][\w-]{1,100}/gi, "[id]"],
  // These begin ordinary words too, such as "user-friendly", so only with a digit.
  [/(?<![\w-])(?:user|acct|account|proj|project|ws|workspace)[-_](?=[a-z_-]{0,100}\d)[\w-]{1,100}/gi, "[id]"],
  [/(?<![\w.])\/(?:home|Users)\/[^/\s"'`:]{1,100}/g, "[home]"],
  [/(?<![a-z])[a-z]:[\\/]{1,4}Users[\\/]{1,4}[^\\/\r\n"'`:]{1,100}/gi, "[home]"],
];

export function hideAccount(text: string): string {
  const home = homedir();
  const start = home.length > 3 ? text.replaceAll(home, "[home]") : text;
  return PATTERNS.reduce((now, [pattern, put]) => now.replace(pattern, put), start);
}
