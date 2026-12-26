// Which screen is open, as the part of the address after "#". So Back works, and a reload stays where it was.

export type SettingsPart = "tools" | "agents" | "approval" | "allowance" | "history" | "page";
export type Route =
  | { screen: "start" }
  | { screen: "home" }
  | { screen: "chat" | "talk" | "run"; id: string } // chat: with the Lead; talk: Just chat; run: work without a chat
  | { screen: "settings"; part: SettingsPart };

const ID = /^[0-9a-f-]{36}$/;
const PARTS: SettingsPart[] = ["tools", "agents", "approval", "allowance", "history", "page"];

export function parseRoute(hash: string): Route | null {
  const [screen, rest] = hash.replace(/^#\/?/, "").split("/");
  switch (screen) {
    case "start":
    case "home":
      return { screen };
    case "chat":
    case "talk":
    case "run":
      return rest !== undefined && ID.test(rest) ? { screen, id: rest } : null;
    case "settings":
      return { screen, part: PARTS.find((part) => part === rest) ?? "tools" };
    default:
      return null;
  }
}

export function routeHash(route: Route): string {
  if ("id" in route) return `#/${route.screen}/${route.id}`;
  return route.screen === "settings" ? `#/settings/${route.part}` : `#/${route.screen}`;
}
