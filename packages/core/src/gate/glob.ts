/* eslint-disable security/detect-object-injection -- indexes are loop counters bounded by array lengths */
// Small glob matcher for a task's allowed_files. Written by hand (no dependency).
// Supports `*` (inside one path segment), `**` (across segments), `?` and {a,b}.
//
// It does not build a RegExp: nested wildcards in a RegExp can backtrack for
// ages on crafted input. The matching below is bounded (see MAX_* limits).

const MAX_PATTERN_LENGTH = 300;
const MAX_ALTERNATIVES = 32;

// Expands the first {a,b,c} group, repeatedly. No nesting. Capped so a pattern
// like {a,b}{a,b}{a,b}... cannot explode.
export function expandBraces(pattern: string): string[] {
  let results = [pattern];
  for (;;) {
    const next: string[] = [];
    let expanded = false;
    for (const p of results) {
      const open = p.indexOf("{");
      const close = open === -1 ? -1 : p.indexOf("}", open);
      if (open === -1 || close === -1) {
        next.push(p);
        continue;
      }
      expanded = true;
      const alternatives = p.slice(open + 1, close).split(",");
      for (const alt of alternatives) next.push(p.slice(0, open) + alt + p.slice(close + 1));
    }
    if (next.length > MAX_ALTERNATIVES) throw new Error("allowed-files pattern has too many {} alternatives");
    results = next;
    if (!expanded) return results;
  }
}

// Matches one path segment against one pattern segment. Only `*` and `?` here.
// Greedy two-pointer version: at worst length * length steps, never exponential.
export function matchSegment(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let starP = -1;
  let starT = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === text[t])) {
      p++;
      t++;
    } else if (p < pattern.length && pattern[p] === "*") {
      starP = p++;
      starT = t;
    } else if (starP !== -1) {
      p = starP + 1;
      t = ++starT;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p++;
  return p === pattern.length;
}

// Matches pattern segments against path segments; a lone "**" matches zero or more segments.
function matchSegments(pat: string[], path: string[]): boolean {
  // seen[i][j] = we already tried pat[i..] against path[j..] and it failed.
  const seen = pat.map(() => new Array<boolean>(path.length + 1).fill(false));
  const walk = (i: number, j: number): boolean => {
    if (i === pat.length) return j === path.length;
    if (seen[i]![j]) return false;
    const segment = pat[i]!;
    let ok: boolean;
    if (segment === "**") ok = walk(i + 1, j) || (j < path.length && walk(i, j + 1));
    else ok = j < path.length && matchSegment(segment, path[j]!) && walk(i + 1, j + 1);
    if (!ok) seen[i]![j] = true;
    return ok;
  };
  return walk(0, 0);
}

function splitPattern(pattern: string): string[] {
  const segments = pattern.split("/").filter((s) => s !== "" && s !== ".");
  // "a**b" inside one segment is just "a*b"; repeated "**" segments collapse to one.
  const fixed = segments.map((s) => (s === "**" ? s : s.replace(/\*{2,}/g, "*")));
  return fixed.filter((s, i) => !(s === "**" && fixed[i - 1] === "**"));
}

const hasWildcard = (pattern: string) => /[*?{]/.test(pattern);

// Does a (clean, forward-slash) relative path match one allowed_files entry?
// A plain entry like `src` or `src/` also allows everything under it.
export function matchesGlob(
  pattern: string,
  filePath: string,
  caseInsensitive = process.platform === "win32",
): boolean {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) return false;
  const fold = (text: string) => (caseInsensitive ? text.toLowerCase() : text);
  const path = fold(filePath).split("/");
  for (const variant of expandBraces(fold(pattern))) {
    const pat = splitPattern(variant);
    if (pat.length === 0) continue;
    if (matchSegments(pat, path)) return true;
    // Directory entry: a no-wildcard pattern that matches the first few segments.
    if (!hasWildcard(variant)) {
      for (let k = 1; k < path.length; k++) if (matchSegments(pat, path.slice(0, k))) return true;
    }
  }
  return false;
}
