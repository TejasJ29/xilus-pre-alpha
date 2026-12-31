// Whether two entries of allowed files can mean the same file. No imports: the page uses this too.

// The only wildcards a path may contain (see SEGMENT in validate-plan.ts).
const GLOB_CHARS = /[*?]/;

// Everything before the first wildcard. For a plain path that is the whole path.
function staticPrefix(path: string): string {
  const at = path.search(GLOB_CHARS);
  return at === -1 ? path : path.slice(0, at);
}

// Conservative on purpose: when unsure, say "overlap". Case-insensitive because of Windows.
export function filesOverlap(a: string, b: string): boolean {
  const x = a.toLowerCase().replace(/\/$/, "");
  const y = b.toLowerCase().replace(/\/$/, "");
  if (x === y) return true;
  if (GLOB_CHARS.test(x) || GLOB_CHARS.test(y)) {
    const px = staticPrefix(x);
    const py = staticPrefix(y);
    return px.startsWith(py) || py.startsWith(px);
  }
  // Directory prefix: "src" contains "src/a.ts", but "src" does not contain "src2/a.ts".
  return y.startsWith(`${x}/`) || x.startsWith(`${y}/`);
}
