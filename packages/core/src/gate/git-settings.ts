// Git's settings can name programs that git then starts: hooks (hook.<name>.command, git 2.54 and
// newer) and filters (filter.<name>.clean, for example Git LFS). core.hooksPath does not stop such a
// hook, and git has no switch for "none of them". So each one is switched off by its name.
//
// The names go in environment variables and not in `-c name=value`: a name may hold a "=".

const NAMED = /^(hook|filter)\.(.*)\.[^.]*$/s;

// The filters that have a program, from the same list.
export function filterNames(list: string): Set<string> {
  const programs = list.split("\0").filter((key) => /\.(?:clean|smudge|process)$/i.test(key));
  return new Set(programs.map((key) => NAMED.exec(key)).flatMap((m) => (m?.[1] === "filter" ? [m[2]!] : [])));
}

// `list` is the output of `git config --list --name-only -z`. Only settings that name a hook, or with
// `filters` also a filter, are switched off; everything else the user has set stays.
export function switchedOff(list: string, { filters }: { filters: boolean }): Record<string, string> {
  const names = { hook: new Set<string>(), filter: new Set<string>() };
  for (const key of list.split("\0")) {
    const [, kind, name] = NAMED.exec(key) ?? [];
    if (name !== undefined) names[kind as "hook" | "filter"].add(name);
  }
  const settings: [string, string][] = [];
  for (const name of names.hook) {
    // An empty event takes the hook off every list; "enabled" is the documented switch.
    settings.push([`hook.${name}.event`, ""], [`hook.${name}.enabled`, "false"]);
  }
  for (const name of filters ? names.filter : []) {
    for (const part of ["clean", "smudge", "process"]) settings.push([`filter.${name}.${part}`, ""]);
    // Otherwise git refuses every file of a filter that does nothing.
    settings.push([`filter.${name}.required`, "false"]);
  }
  const env: Record<string, string> = {};
  for (const [i, [key, value]] of settings.entries()) {
    // Bytes that are no valid text were replaced when git's output was read, so this would switch off
    // another name than the one git uses.
    if (key.includes("\ufffd")) throw new Error("a hook or filter has a name that is not valid text");
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  }
  return settings.length === 0 ? {} : { ...env, GIT_CONFIG_COUNT: String(settings.length) };
}
