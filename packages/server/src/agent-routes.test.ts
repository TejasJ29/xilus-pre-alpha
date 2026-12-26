import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { claudeAdapter } from "../../core/src/agents/claude-adapter.ts";
import { createCrew } from "../../core/src/agents/crew.ts";
import { createConnections } from "../../core/src/agents/connections.ts";
import { KNOWN_TOOLS } from "../../core/src/agents/known-tools.ts";
import { createAgentRegistry } from "../../core/src/agents/registry.ts";
import { openDatabase } from "../../core/src/storage/db.ts";
import { registerAgentRoutes } from "./agent-routes.ts";

// Claude as this Node program, so no test depends on what is installed. The token, host and origin
// checks are in server.ts and are tested there.
function setup(off: string[] = []) {
  const versionArgs = ["-e", "console.log('1.0.0')"];
  const adapter = { ...claudeAdapter, program: process.execPath, versionArgs };
  const registry = createAgentRegistry([adapter], { off });
  const tools = [{ ...KNOWN_TOOLS[0]!, signIn: undefined }];
  const db = openDatabase(":memory:");
  const crew = createCrew(db, [adapter], registry);
  const connections = createConnections(db, registry, [adapter], { tools, crew });
  const app = Fastify();
  registerAgentRoutes(app, registry, connections, (reply, status) => reply.code(status).send({}));
  return app;
}

const put = (app: ReturnType<typeof setup>, id: string, payload: object) =>
  app.inject({ method: "PUT", url: `/api/connections/agents/${id}`, payload });

describe("connection routes", () => {
  it("looks, shows and switches", async () => {
    const app = setup();
    const before = await app.inject("/api/connections");
    expect(before.json()).toMatchObject({ checkedAt: null, tools: [{ state: "checking" }] });
    const checked = await app.inject({ method: "POST", url: "/api/connections/check", payload: {} });
    expect(checked.json()).toMatchObject({ tools: [{ state: "ready", version: "1.0.0" }] });

    const off = await put(app, "claude-opus", { on: false });
    expect(off.statusCode).toBe(200);
    expect(off.json().tools[0].agents[0]).toMatchObject({ id: "claude-opus", on: false });
    expect((await app.inject("/api/agents")).json()[0]).toMatchObject({ available: false });
  });

  it("refuses bad input, unknown agents and a switch against the setting", async () => {
    const app = setup(["claude-opus"]);
    for (const payload of [{}, { on: "yes" }, { on: true, also: 1 }]) {
      expect((await put(app, "claude-haiku", payload)).statusCode).toBe(400);
    }
    const extra = await app.inject({ method: "POST", url: "/api/connections/check", payload: { now: true } });
    expect(extra.statusCode).toBe(400);
    const tooBig = await put(app, "claude-haiku", { on: true, pad: "x".repeat(2000) });
    expect(tooBig.statusCode).toBe(413);
    expect((await put(app, "BAD_ID", { on: true })).statusCode).toBe(404);
    expect((await put(app, "nobody", { on: true })).json()).toEqual({ error: "this app has no such agent" });
    const held = await put(app, "claude-opus", { on: true });
    expect(held.statusCode).toBe(409);
    expect(held.json().error).toMatch(/ACR_AGENTS_OFF/);
  });

  it("chooses who leads, and lets the others follow", async () => {
    const app = setup();
    await app.inject({ method: "POST", url: "/api/connections/check", payload: {} });
    const choose = (role: string, payload: object) =>
      app.inject({ method: "PUT", url: `/api/connections/crew/${role}`, payload });
    const sonnet = { tool: "claude", model: "sonnet" };
    for (const payload of [{}, { tool: "claude" }, { follow: false }, { ...sonnet, follow: true }]) {
      expect((await choose("lead", payload)).statusCode).toBe(400);
    }
    expect((await choose("boss", sonnet)).statusCode).toBe(404);
    expect((await choose("lead", { follow: true })).statusCode).toBe(409);
    expect((await choose("lead", { ...sonnet, model: "gpt" })).statusCode).toBe(409);
    expect((await choose("lead", sonnet)).json().crew.lead).toEqual({
      ...{ ...sonnet, name: "Claude Sonnet", isChosen: true },
    });
    expect((await choose("reviewer", { tool: "claude", model: "opus" })).json().crew.reviewer.isChosen).toBe(
      true,
    );
    expect((await choose("reviewer", { follow: true })).json().crew.reviewer.isChosen).toBe(false);
  });

  it("switches a whole tool, and refuses what it cannot do with a reason", async () => {
    const app = setup();
    await app.inject({ method: "POST", url: "/api/connections/check", payload: {} });
    const tool = (id: string, payload: object) =>
      app.inject({ method: "PUT", url: `/api/connections/tools/${id}`, payload });
    const wrong = [{}, { on: false, model: "a/b" }, { on: true, model: 5 }, { on: true, key: "x" }];
    for (const payload of [...wrong, { on: true, model: "x".repeat(201) }]) {
      expect((await tool("claude", payload)).statusCode).toBe(400);
    }
    expect((await tool("BAD_ID", { on: true })).statusCode).toBe(404);
    expect((await tool("nothing", { on: true })).statusCode).toBe(404);
    const last = await tool("claude", { on: false });
    expect(last.statusCode).toBe(409);
    expect(last.json().error).toMatch(/at least one of its agents has to stay on/);
    expect((await tool("claude", { on: true })).json()).toMatchObject({ tools: [{ id: "claude" }] });
  });
});
