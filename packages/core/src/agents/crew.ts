// Which AI leads, which one checks finished work and which one answers in the plain chat. The user only has to
// choose the Lead: the others follow it until the user chooses for them too.
import type { Job, Thinker } from "../runner/run-reader.ts";
import type { RunExtras } from "../runner/run-agent.ts";
import type { Database } from "../storage/db.ts";
import { payloadOrEmpty, saveEvent } from "../storage/events.ts";
import type { AgentAdapter } from "./adapter.ts";
import type { AgentRegistry } from "./registry.ts";

export const CREW_ROLES = ["lead", "reviewer", "chat"] as const;
export type CrewRole = (typeof CREW_ROLES)[number];
export type Member = { tool: string; model: string };
export type MemberView = Member & { name: string; isChosen: boolean }; // false: it follows the Lead
export type CrewView = Record<CrewRole, MemberView>;

export type Crew = {
  thinkerFor: (job: Job) => Thinker | null; // null: Claude with its usual model for the job
  // `member` null: follow the Lead again. The caller has checked that the tool can do it.
  set: (role: CrewRole, member: Member | null) => void;
  uses: (tool: string) => CrewRole[]; // what it does now
  hasYes: (tool: string, model: string) => boolean; // the user agreed to it for one of these before
  view: () => CrewView;
};

// What Claude does each job with until the user chooses a Lead.
const USUAL: Record<CrewRole, Member> = {
  lead: { tool: "claude", model: "opus" },
  reviewer: { tool: "claude", model: "sonnet" },
  chat: { tool: "claude", model: "sonnet" },
};

export const isClaudeModel = ({ agents }: AgentAdapter, model: string) =>
  agents.some((agent) => agent.model === model);

export function createCrew(
  db: Database,
  adapters: AgentAdapter[],
  registry: Pick<AgentRegistry, "switchOf">,
  extras?: RunExtras, // only for tests
): Crew {
  const able = adapters.filter(({ canThink }) => canThink);
  const chosen = new Map<CrewRole, Member>();
  const yes = new Set<string>();
  const keyOf = ({ tool, model }: Member) => `${tool} ${model}`;

  const isKnown = ({ tool, model }: Member) => {
    const adapter = able.find(({ id }) => id === tool);
    if (adapter === undefined) return false;
    return adapter.modelPick?.isModel(model) ?? isClaudeModel(adapter, model);
  };

  // Read once, at the start. A tool or a model this version does not know counts as not chosen.
  const rows = db.prepare("SELECT payload FROM events WHERE type = 'crew_chosen' ORDER BY id").iterate();
  for (const row of rows) {
    const { role, tool, model } = payloadOrEmpty(row.payload);
    const known = CREW_ROLES.find((one) => one === role);
    if (known === undefined) continue;
    const member = { tool: String(tool), model: String(model) };
    if (isKnown(member)) {
      chosen.set(known, member);
      yes.add(keyOf(member));
    } else {
      chosen.delete(known);
    }
  }

  // Null: nothing is chosen that would change what Claude does by itself.
  function memberFor(job: Job): Member | null {
    const own = job === "helper" ? undefined : chosen.get(job);
    if (own !== undefined) return own;
    const lead = chosen.get("lead");
    // With one of Claude's models as the Lead, the smaller jobs stay with its smaller models.
    return lead === undefined || lead.tool === "claude" ? null : lead;
  }

  function problemOf(adapter: AgentAdapter): string | null {
    // Claude's switches are only about who gets steps.
    if (adapter.modelPick === undefined) return null;
    const { chosenOn = false, heldOff = true } = registry.switchOf(adapter.id) ?? {};
    return chosenOn && !heldOff ? null : `${adapter.name} is switched off, so nothing is sent to its company`;
  }

  function nameOf({ tool, model }: Member): string {
    const adapter = able.find(({ id }) => id === tool);
    const agent = adapter?.modelPick ? undefined : adapter?.agents.find((one) => one.model === model);
    return agent?.name ?? `${adapter?.name ?? tool} (${model})`;
  }

  const now = (role: CrewRole): Member => memberFor(role) ?? USUAL[role];

  return {
    thinkerFor(job) {
      const member = memberFor(job);
      const adapter = able.find(({ id }) => id === member?.tool);
      if (member === null || adapter === undefined) return null;
      return { adapter, model: member.model, problem: () => problemOf(adapter), extras };
    },
    set(role, member) {
      if (member !== null && !isKnown(member)) throw new Error("this AI cannot do that");
      saveEvent(db, { type: "crew_chosen", payload: { role, ...(member ?? { tool: null, model: null }) } });
      if (member === null) chosen.delete(role);
      else {
        chosen.set(role, member);
        yes.add(keyOf(member));
      }
    },
    hasYes: (tool, model) => yes.has(keyOf({ tool, model })),
    uses: (tool) => CREW_ROLES.filter((role) => now(role).tool === tool),
    view() {
      const one = (role: CrewRole): MemberView => {
        const member = now(role);
        return { ...member, name: nameOf(member), isChosen: chosen.has(role) };
      };
      return { lead: one("lead"), reviewer: one("reviewer"), chat: one("chat") };
    },
  };
}
