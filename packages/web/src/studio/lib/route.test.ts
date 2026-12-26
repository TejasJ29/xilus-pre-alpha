import { expect, test } from "vitest";
import { parseRoute, routeHash, type Route } from "./route.ts";

const id = "00000001-0000-4000-8000-000000000000";

test("every screen has an address that leads back to it", () => {
  const routes: Route[] = [
    { screen: "start" },
    { screen: "home" },
    { screen: "chat", id },
    { screen: "talk", id },
    { screen: "run", id },
    { screen: "settings", part: "history" },
  ];
  for (const route of routes) expect(parseRoute(routeHash(route))).toEqual(route);
});

test("anything else leads nowhere", () => {
  expect(parseRoute("")).toBeNull();
  expect(parseRoute("#token=abc")).toBeNull();
  expect(parseRoute("#/chat/../../x")).toBeNull();
  expect(parseRoute("#/chat")).toBeNull();
  expect(parseRoute("#/settings/nonsense")).toEqual({ screen: "settings", part: "tools" });
});
