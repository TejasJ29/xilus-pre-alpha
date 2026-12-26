// Cleans text before it goes into the event log: secrets are replaced and
// long text is cut. Agent output is untrusted and may contain real credentials.
//
// Every pattern here must run in linear time. The text is untrusted and can be large, and a
// pattern that backtracks badly (ReDoS) would freeze the server. Patterns that begin with a run
// of characters use a lookbehind such as (?<![\w-]) so they can only start where a run starts.

import { stripVTControlCharacters } from "node:util";
import { removeHidden } from "../hidden-chars.ts";

const MARK = "[REDACTED]";

// The text as somebody reads it: without hidden characters and without the codes that colour a terminal.
// Hidden characters go first, but not the marks of those codes: a broken code would stay as visible text.
const CODE_MARKS = "\u001b\u009b\u0007\u009c";
export function bareText(text: string): string {
  const codesOnly = removeHidden(text, `\n\r\t${CODE_MARKS}`);
  return removeHidden(stripVTControlCharacters(codesOnly), "\n\r\t");
}

// Order matters: specific token shapes first, then command-line flags, then generic key=value.
const PATTERNS: { re: RegExp; replace: string }[] = [
  // Private key blocks (PGP and PEM). A block with no end line is hidden to the end of the text.
  {
    re: /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g,
    replace: MARK,
  },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, replace: MARK },
  { re: /\bsk-ant-[A-Za-z0-9_-]{8,}/g, replace: MARK },
  { re: /\bsk-[A-Za-z0-9_-]{20,}/g, replace: MARK },
  { re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g, replace: MARK }, // Stripe secret and restricted keys
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, replace: MARK },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, replace: MARK },
  { re: /\bgl(?:pat|rt|dt)-[A-Za-z0-9_-]{20,}/g, replace: MARK }, // GitLab
  { re: /\bhf_[A-Za-z0-9]{30,}/g, replace: MARK }, // Hugging Face
  { re: /\bpypi-[A-Za-z0-9_-]{50,}/g, replace: MARK },
  { re: /\bdo[opr]_v1_[a-f0-9]{64}/g, replace: MARK }, // DigitalOcean
  { re: /\bshp(?:at|ca|pa|ss)_[A-Fa-f0-9]{32}/g, replace: MARK }, // Shopify
  { re: /\bSG\.[A-Za-z0-9_-]{20,24}\.[A-Za-z0-9_-]{39,}/g, replace: MARK }, // SendGrid
  { re: /\bGOCSPX-[A-Za-z0-9_-]{20,}/g, replace: MARK }, // Google sign-in secret
  { re: /\bya29\.[A-Za-z0-9_-]{30,}/g, replace: MARK }, // Google access token
  { re: /\bnpm_[A-Za-z0-9]{36}/g, replace: MARK },
  { re: /\bAIza[0-9A-Za-z_-]{35}/g, replace: MARK }, // Google API key
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: MARK }, // AWS access key ids
  { re: /\b(?:xox[abprs]|xapp)-[A-Za-z0-9-]{10,}/g, replace: MARK }, // Slack
  { re: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]+/gi, replace: MARK },
  // JWT. The lookbehind matters: with \b, a long "eyJ-eyJ-eyJ-…" run would be tried from every dash.
  { re: /(?<![\w-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, replace: MARK },
  // The end of a private key whose first line is missing, as when it was cut off.
  {
    re: /(?<![A-Za-z0-9+/=\s])[A-Za-z0-9+/=\s]{40,}(?=-----END [A-Z ]*PRIVATE KEY)/g,
    replace: `${MARK}\n`,
  },
  // scheme://user:password@host: keep the user and host, hide the password. It can hold an @ itself.
  { re: /(?<![\w+.-])([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s/]+(?=@)/gi, replace: `$1${MARK}` },
  // In the address of a database also a "/". Digits before it are a port.
  {
    re: /(?<![\w+.-])((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|ftps?|sftp|ldaps?|smtps?):\/\/[^\s:/@]*:)(?!\d{1,5}\/)(?:[^\s/]|\/(?!\/))+(?=@)/gi,
    replace: `$1${MARK}`,
  },
  { re: /(Authorization["']?[ \t]*[:=][ \t]*["']?Basic[ \t]+)[A-Za-z0-9+/=._~-]+/gi, replace: `$1${MARK}` },
  { re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replace: `Bearer ${MARK}` },
  { re: /\b((?:AccountKey|SharedAccessKey)=)[^;\s"']+/gi, replace: `$1${MARK}` }, // Azure connection strings
];

const KEY_SHAPES = PATTERNS.filter(({ replace }) => replace === MARK);

// Key names whose values are secrets: exact names, *_PASSWORD style suffixes and camelCase ones
// such as apiKey or accessToken. Used for object keys (cleanDeep) and, more loosely, in text.
const SECRET_NAME =
  /^(?:password|passwd|pwd|secret|token|api[_-]?key|x-api-key|authorization|cookie|private[_-]?key|access[_-]?key|client[_-]?secret|passphrase|credentials?)$/i;
const SECRET_SUFFIX = /[_-](?:password|passwd|token|secret|key|cookie|credentials?)$/i;
const SECRET_SHORT = /_(?:pass|pwd|auth)$/i; // DB_PASS, MYSQL_PWD, npm's _auth
const SECRET_CAMEL = /[a-z0-9](?:Password|Token|Secret|Key)$/;

export function isSecretName(name: string): boolean {
  return (
    SECRET_NAME.test(name) || SECRET_SUFFIX.test(name) || SECRET_SHORT.test(name) || SECRET_CAMEL.test(name)
  );
}

// In free text any key that merely contains one of these words counts too (my_db_password_2=…).
const SECRET_WORD =
  /password|passwd|passphrase|secret|token|api[_-]?key|credential|private[_-]?key|access[_-]?key|authorization|cookie/i;

function isSecretTextKey(name: string): boolean {
  return isSecretName(name) || SECRET_WORD.test(name);
}

// --password hunter2, --token abc. The value may not start with "-", so a following flag is never
// swallowed, and a flag that is not secret leaves its value alone.
const FLAG_AND_VALUE = /(?<![\w-])(--[\w-]+)([ \t]+)(?!-)("[^"\r\n]*"|'[^'\r\n]*'|[^\s"']+)/g;

function redactFlags(text: string): string {
  return text.replace(FLAG_AND_VALUE, (whole: string, flag: string, space: string) =>
    isSecretTextKey(flag.replace(/^-+/, "")) ? `${flag}${space}${MARK}` : whole,
  );
}

// `name = value`, `name: value` and `name => value`, with optional quotes around the name. Also JSON
// inside a string ({\"name\":\"value\"}) and settings["name"] = "value".
// eslint-disable-next-line security/detect-unsafe-regex -- every part can match in one way only; see the test on long runs
const KEY_AND_SEPARATOR = /(?<![\w-])([\w-]+)((?:\\?["'])?\]?[ \t]*(?:=>|[=:])[ \t]*(?:\\(?=["']))?)/g;
// How far a value goes. Sticky (y): each one only looks at the text where the value starts.
const DOUBLE_QUOTED = /"[^"\r\n]*"?/y;
const SINGLE_QUOTED = /'[^'\r\n]*'?/y;
const REST_OF_LINE = /[^\r\n]*/y;
const ONE_WORD = /[^\s"',;]*/y;
const AUTH_SCHEME = /^(?:Basic|Bearer|Digest|Token)[ \t]+/i;

function valueEnd(text: string, start: number, toLineEnd: boolean): number {
  const first = text.charAt(start);
  const re =
    first === '"' ? DOUBLE_QUOTED : first === "'" ? SINGLE_QUOTED : toLineEnd ? REST_OF_LINE : ONE_WORD;
  re.lastIndex = start;
  re.exec(text); // always matches here (possibly empty), leaving lastIndex at the value's end
  return re.lastIndex;
}

// Keeps the key and separator, hides the value. A quoted value is hidden up to its closing quote.
// `key: value` without quotes is hidden to the end of the line ("password: correct horse battery"),
// `key=value` only up to the next space, comma or semicolon ("API_KEY=x other=1").
function redactKeyValues(text: string): string {
  const re = new RegExp(KEY_AND_SEPARATOR); // own copy: lastIndex is moved by hand below
  let out = "";
  let copied = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const [whole, name = "", separator = ""] = m;
    if (!isSecretTextKey(name)) continue;
    const start = m.index + whole.length;
    const toLineEnd = separator.includes(":") && !separator.includes("=");
    const end = valueEnd(text, start, toLineEnd);
    let hideFrom = start;
    if (toLineEnd) {
      // "Authorization: Bearer x" keeps the word Bearer, like the Bearer pattern above.
      const scheme = AUTH_SCHEME.exec(text.slice(start, Math.min(end, start + 20)));
      if (scheme) hideFrom += scheme[0].length;
    }
    if (end <= hideFrom) continue; // nothing to hide
    out += text.slice(copied, hideFrom) + MARK;
    copied = end;
    re.lastIndex = end;
  }
  return out + text.slice(copied);
}

export function redactSecrets(text: string): string {
  const out = redactPlain(text);
  // A character that shows nothing could split a secret so that no pattern sees it. Only then they
  // are taken out: some languages and emoji need them.
  const bare = bareText(text);
  if (bare === text) return out;
  const found = redactPlain(bare);
  return found === bare ? out : found;
}

// Only the patterns of real keys, no guesses from words such as "password: ...". For text the user
// writes, where a guess would refuse an ordinary sentence.
export const holdsKey = (text: string): boolean => {
  const bare = bareText(text);
  return KEY_SHAPES.some(({ re }) => bare.search(re) !== -1);
};

// A plan is full of "password: at least 8 characters" and STORAGE_KEY = "todos-v1". There a name alone
// says nothing, so the value must look like a password too. Design "tokens" are colours and sizes.
// eslint-disable-next-line security/detect-unsafe-regex -- anchored, a few fixed words
const DESIGN_TOKENS = /^(?:design-?|colou?r-?|css-?)?tokens$/i;
const STYLE = /^(?:#[0-9a-f]{3,8}|[\d.]+(?:px|r?em|v[hw]|m?s))$/i; // a colour or a size
const VALUE_CHARS = 200; // enough to judge a value, and keeps a long line quick
// "password_hash: sha256" says how something is made. Compared in lower case and without - and _.
const METHODS =
  /^(?:(?:hmac|pbkdf2)?sha(?:1|224|256|384|512)|md5|argon2(?:i|d|id)?|pbkdf2|[hre]s(?:256|384|512)|aes(?:128|192|256)(?:gcm|cbc|ctr)?|ed25519|oauth[12]|base64(?:url)?|utf8|uuidv?[1-8]|u?int(?:32|64))$/;
// "bcrypt12-hash", "at-least-8-characters", "8chars", "minLength8": words that say how it is made or how long
// it must be. "password=8-20" does so without a word.
const DESCRIBES =
  // eslint-disable-next-line security/detect-unsafe-regex -- a few fixed words, nothing in it repeats
  /(?<![a-z])(?:[bs]crypt|argon|pbkdf|hashed|at[-_]?(?:least|most)|(?:min|max)?length|minimum|maximum|(?:char(?:acter)?|letter|digit|symbol|byte)s?|numbers)(?![a-z])/i;
const LENGTH = /^\d{1,3}-\d{1,3}$/;
// Where code reads a value instead of holding it: process.env.KEY1, req.body.password2, $DB_PASS1.
const READ_IN_CODE =
  // eslint-disable-next-line security/detect-unsafe-regex -- anchored, and a dot starts every repeat
  /^(?:(?:process\.env|import\.meta\.env|os\.environ|env|config|settings|secrets|this|self|req|request|res|response|body|data|form|props|state)(?:\.[\w$]+)+|\$[A-Z_][A-Z0-9_]*)$/;
// user.password1, form.newToken2: code that reads a value with such a name.
const MEMBER = /^[a-z_$][\w$]*(?:\.[\w$]+)+$/i;
const isSecretMember = (value: string) =>
  MEMBER.test(value) && isSecretTextKey(value.slice(value.lastIndexOf(".") + 1));
// <token1>, {user1}, [REDACTED], ${KEY1}: something else goes there.
const PLACEHOLDER = /^(?:[<{[|]|\$[{(])/;

// The value as far as it can be a password; "" if it is code or a placeholder.
function passwordPart(value: string): string {
  const bare = value.replace(/^[\\"'`]+/, "");
  if (PLACEHOLDER.test(bare)) return "";
  const [word = ""] = bare.split(/[\s"'`,;\\]/, 1);
  // Between quotes a bracket is a character like any other.
  const isQuoted = /^\\?["']/.test(value);
  const at = isQuoted ? -1 : word.search(/[()[\]{}<>|]/);
  if (at === -1) return word;
  // hunter2(prod) is a password with a remark; getToken1(user) and tokens2[0] are code.
  const head = word.slice(0, at);
  return word.charAt(at) === "(" && !/[a-z][A-Z]|[_.$]/.test(head) ? head : "";
}

function looksLikePassword(name: string, value: string): boolean {
  if (!isSecretTextKey(name) || DESIGN_TOKENS.test(name.replace(/^-+/, ""))) return false;
  const bare = passwordPart(value).replace(/[.:!?)]+$/, "");
  // STORAGE_KEY, data-key: a "key" can be anything, so only a long unbroken value counts there.
  if (!SECRET_WORD.test(name) && /key$/i.test(name) && !/^[A-Za-z0-9+/=]{16,}$/.test(bare)) return false;
  return bare.length >= 6 && /[a-z]/i.test(bare) && /\d/.test(bare) && !saysOther(bare);
}

// A colour, a size, a method, a length, or code that reads it.
const saysOther = (value: string): boolean =>
  STYLE.test(value) ||
  METHODS.test(value.toLowerCase().replace(/[-_]/g, "")) ||
  LENGTH.test(value) ||
  DESCRIBES.test(value) ||
  READ_IN_CODE.test(value) ||
  isSecretMember(value);

// password=swordfish or "password": "swordfish": words without a digit. Only written this way, as in a
// settings file or an address. "password: required" and "password = value" are ordinary sentences and code.
const PASSWORD_NAME =
  // eslint-disable-next-line security/detect-unsafe-regex -- anchored; the name is one word already
  /^-{0,2}(?:\w*password|(?:\w*_)?(?:passwd|passphrase|pwd|pass|secret))$/i;
// eslint-disable-next-line security/detect-unsafe-regex -- anchored, and - or _ starts every repeat
const PLAIN_WORDS = /^(["']?)([a-z]+(?:[-_][a-z]+)*)\\?\1(?=$|[\s"',;&)}\]`]|[.!?](?:\s|$))/i;
const ORDINARY_WORDS = new Set(
  (
    "access boolean change changeme default disabled dummy enabled example fake hashed here hidden invalid masked missing not " +
    "newpassword optional passphrase password placeholder postgres redacted required result secret " +
    "string toggle undefined userpassword visible your yourpassword"
  ).split(" "),
);

function isPlainPassword(name: string, separator: string, value: string): boolean {
  if (!PASSWORD_NAME.test(name)) return false;
  const isSetting = separator === "=";
  const bare = passwordPart(value).replace(/[.:!?)]+$/, "");
  // Tests print "pass=1250", so that name does not count for numbers.
  if (!/^-*pass$/i.test(name) && !saysOther(bare)) {
    if (/^\d{6,}$/.test(bare)) return true;
    if (isSetting && bare.length >= 4 && /\d/.test(bare)) return true;
  }
  if (!isSetting && !/^["']/.test(value)) return false;
  const words = PLAIN_WORDS.exec(value)?.[2] ?? "";
  // userInput is a name in code.
  if (words.length < 6 || /[a-z][A-Z]/.test(words)) return false;
  return !words.split(/[-_]/).some((word) => ORDINARY_WORDS.has(word.toLowerCase()));
}

// "The password is hunter2", "**Password:** hunter2", "password (admin): hunter2", "API key: 9f8e...", also
// with the value alone in the next line. Every part has a length limit, so this stays quick.
const IN_A_SENTENCE =
  // eslint-disable-next-line security/detect-unsafe-regex -- see above
  /(?<![a-z0-9])(?:(password|passwd|passphrase|passcode)|token|secret|(?:api|access|secret|private|signing|encryption)[ _-]?key)[*_`"']{0,3}(?:[ \t]{1,3}(?:\([^()\r\n]{1,40}\)|(?:for|of)[ \t][^\r\n.,:;()]{1,40}?))?(?:[ \t]{0,3}(?:[:=]|->)|[ \t]{1,3}(is|was|to)(?=[\s:*`"']))[*`]{0,3}:?[ \t]{0,8}(\r?\n[ \t]{0,8})?[*_`"'(]{0,3}/gi;
const UNBROKEN = /[^\s`"',;]*/y;
const ENDS_LINE = /[*_`"'.)]*[ \t]*(?:\r?\n|$)/y;
const NAMED_LIKE_A_FIELD = /^(?:pass|field|input|column)/i;
// OPENWEATHER_V2_KEY, src/auth2.ts, https://example.com/v2 and /api/v1/login are no keys.
// eslint-disable-next-line security/detect-unsafe-regex -- anchored, and a sign starts every repeat
const NAME_OR_PLACE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$|\.[a-z]{2,4}$|:\/\//;
const PATH = /^(?:~|\.{1,2})?\//;
// "Send the password to X": X is where it goes. "Set the password to X": X is the password.
const SENT =
  /\b(?:add|attach|bind|compare|copy|forward|map|move|pass|post|redirect|rename|return|save|send|store|submit|write)(?:e?s|d)?\b(?!.*\b(?:chang|configur|default|init|mak|reset|set|switch|updat)[a-z]*\b|.*\bus(?:e|es|ing)\b)/i;
const BEFORE = 80; // characters of the same sentence, enough for its verb

// A real key is random. In a name every part is a word, a number, or both: color-primary-500, k8s-secret-1.
const ORDINARY_PART = /^(?:[A-Z]?[a-z]+(?:[A-Z][a-z]+)*|[a-z]{4,}\d{1,4}|\d{1,4})$/;
const looksRandom = (value: string): boolean =>
  value
    .split(/[-_./:]+/)
    .filter((part) => !ORDINARY_PART.test(part))
    .join("").length >= 6; // so "k8s" and "v2" do not make a name random

function isSaidPassword(isPassword: boolean, value: string): boolean {
  if (!looksLikePassword("password", value)) return false;
  const bare = value.replace(/[.:!?)*_]+$/, "");
  if (bare.split(/[-_]/).some((part) => METHODS.test(part.toLowerCase()))) return false;
  if (PATH.test(bare) && !looksRandom(bare)) return false;
  if (isPassword) return !NAMED_LIKE_A_FIELD.test(bare);
  // Much is called a token or a secret, so there only a long one counts.
  return bare.length >= 12 && !NAME_OR_PLACE.test(bare) && looksRandom(bare);
}

function isSentThere(text: string, at: number, link: string | undefined): boolean {
  if (link?.toLowerCase() !== "to") return false;
  const sentence = text.slice(Math.max(0, at - BEFORE), at).split(/[.!?;:]\s|\n/);
  return SENT.test(sentence.at(-1) ?? "");
}

// Where such a value begins and ends.
function* saidPasswords(text: string): Generator<{ start: number; end: number }> {
  const re = new RegExp(IN_A_SENTENCE); // own copy: lastIndex is moved by hand below
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const [whole, password, link, newLine] = m;
    const start = m.index + whole.length;
    const [value = ""] = text.slice(start, start + VALUE_CHARS).split(/[\s`"',;]/, 1);
    if (!isSaidPassword(password !== undefined, value) || isSentThere(text, m.index, link)) continue;
    UNBROKEN.lastIndex = start;
    UNBROKEN.exec(text);
    const end = UNBROKEN.lastIndex;
    ENDS_LINE.lastIndex = end;
    if (newLine !== undefined && !ENDS_LINE.test(text)) continue;
    yield { start, end };
    re.lastIndex = end;
  }
}

function redactSaidPasswords(text: string): string {
  let out = "";
  let copied = 0;
  for (const { start, end } of saidPasswords(text)) {
    out += text.slice(copied, start) + MARK;
    copied = end;
  }
  return out + text.slice(copied);
}

function holdsPassword(text: string): boolean {
  for (const [, flag = "", , value = ""] of text.matchAll(FLAG_AND_VALUE)) {
    if (looksLikePassword(flag.slice(2), value.slice(0, VALUE_CHARS))) return true;
  }
  for (const { 0: whole, 1: name = "", 2: separator = "", index } of text.matchAll(KEY_AND_SEPARATOR)) {
    const start = index + whole.length;
    const value = text.slice(start, start + VALUE_CHARS).replace(AUTH_SCHEME, "");
    if (looksLikePassword(name, value) || isPlainPassword(name, separator, value)) return true;
  }
  return saidPasswords(text).next().done === false;
}

// The patterns that are no key shape: a password in an address, Bearer, Basic and the like.
const OTHER_PATTERNS = PATTERNS.filter(({ replace }) => replace !== MARK);
// "Bearer authentication": a real token has a digit. And what was hidden already is no secret any more.
const NO_SECRET = /^Bearer\s\D*$|[:=]\[REDACTED\]$/i;

const looksSecret = (text: string): boolean =>
  KEY_SHAPES.some(({ re }) => text.search(re) !== -1) ||
  OTHER_PATTERNS.some(({ re }) => (text.match(re) ?? []).some((hit) => !NO_SECRET.test(hit))) ||
  holdsPassword(text);

// For a plan an agent wrote. Refuses less than redactSecrets hides, and more than holdsKey finds.
export function holdsLikelySecret(text: string): boolean {
  // Both ways, like redactSecrets: a hidden character can split a key, or glue a word onto it.
  const bare = bareText(text);
  return looksSecret(text) || (bare !== text && looksSecret(bare));
}

// Every real key in a text, as it stands there. Never store or show what this gives.
export const findKeys = (text: string): string[] => KEY_SHAPES.flatMap(({ re }) => text.match(re) ?? []);

function redactPlain(text: string): string {
  let out = text;
  for (const { re, replace } of PATTERNS) out = out.replace(re, replace);
  return redactSaidPasswords(redactKeyValues(redactFlags(out)));
}

export function truncate(text: string, max = 4000): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}… [truncated ${text.length - max} chars]`;
}

// Redact first, then cut: cutting first could split a secret and leave half of it visible.
// A huge input is first cut to a little over the limit, so the patterns never see megabytes;
// the extra 1024 characters let a secret that crosses the limit still be recognised whole.
export function clean(text: string, max = 4000): string {
  const tooLong = text.length > max + 1024;
  const redacted = redactSecrets(tooLong ? text.slice(0, max + 1024) : text);
  if (!tooLong) return truncate(redacted, max);
  return `${redacted.slice(0, max)}… [truncated ${text.length - max} chars]`;
}

// Untrusted input can be huge; keep the first 200 items of an array or keys of an object.
export const MAX_ITEMS = 200;
const MAX_KEY_CHARS = 100;

// Applies clean() to every string inside an object or array, and hides the whole value of any
// key that names a secret (password, token, apiKey, …). Depth is limited because the input is
// untrusted and could be deeply nested.
export function cleanDeep(value: unknown, max = 4000, depth = 0): unknown {
  if (typeof value === "string") return clean(value, max);
  if (depth > 8) return "[too deep]";
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((v) => cleanDeep(v, max, depth + 1));
    if (value.length > MAX_ITEMS) items.push(`[${value.length - MAX_ITEMS} more items]`);
    return items;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    const out: [string, unknown][] = entries
      .slice(0, MAX_ITEMS)
      .map(([k, v]) => [
        clean(k, MAX_KEY_CHARS),
        isSecretName(k) && v !== null ? MARK : cleanDeep(v, max, depth + 1),
      ]);
    if (entries.length > MAX_ITEMS) out.push(["[more]", `${entries.length - MAX_ITEMS} more keys`]);
    return Object.fromEntries(out);
  }
  return value;
}

// Cleans one event payload. Each value is cleaned on its own, so it gets the full depth limit.
export function cleanPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const hidden = (key: string, value: unknown) => isSecretName(key) && value !== null;
  return Object.fromEntries(
    Object.entries(payload).map(([key, value]) => [
      clean(key, MAX_KEY_CHARS),
      hidden(key, value) ? MARK : cleanDeep(value),
    ]),
  );
}
