// The settings that change who decides, or how long the agents may go on, in words. All of them are the user's.
import type { EventType } from "../storage/events.ts";
import { you, type Say } from "./say.ts";
import { agentName, aiName } from "./words.ts";

const approvalMode: Say = ({ payload: { mode } }) => {
  if (mode === "auto") return you("You let the Lead approve finished steps");
  return mode === "manual" ? you("You chose to approve every finished step yourself") : null;
};

const autoPick: Say = ({ payload: { on } }) => {
  if (typeof on !== "boolean") return null;
  return you(`You ${on ? "let the app pick" : "stopped the app from picking"} the AI for each step`);
};

const crew: Say = ({ payload: { role, tool, model } }) => {
  // Without a tool it does again what it did before the user chose one.
  const ai = typeof tool === "string" ? aiName(tool, model) : null;
  switch (role) {
    case "lead":
      return you(ai === null ? "You went back to the usual Lead" : `You made ${ai} the Lead`);
    case "reviewer":
      return you(ai === null ? "You let the reviewer follow the Lead again" : `You made ${ai} the reviewer`);
    case "chat":
      return you(ai === null ? "You let Just chat follow the Lead again" : `You chose ${ai} for Just chat`);
    default:
      return null;
  }
};

const agentSwitched: Say = ({ payload: { agentId, on, model } }) => {
  if (typeof agentId !== "string" || typeof on !== "boolean") return null;
  const name = typeof model === "string" ? aiName(agentId, model) : agentName(agentId);
  return you(`You switched ${name} ${on ? "on" : "off"}`);
};

const isLimit = (value: unknown): value is number | null => value === null || typeof value === "number";
const limitText = (limit: number | null) => (limit === null ? "off" : `${limit}%`);

const limits: Say = ({ payload: { five_hour, seven_day } }) =>
  isLimit(five_hour) && isLimit(seven_day)
    ? you(`You set your allowance limits: 5-hour ${limitText(five_hour)}, weekly ${limitText(seven_day)}`)
    : null;

const WINDOWS = new Map<unknown, string>([
  ["five_hour", "5-hour"],
  ["seven_day", "weekly"],
]);

const goOnAnyway: Say = ({ payload }) => {
  const window = WINDOWS.get(payload.window);
  return window === undefined
    ? null
    : you(`You let the agents go on, although your ${window} allowance ran low`);
};

export const ABOUT_SETTINGS: [EventType, Say][] = [
  ["approval_mode_set", approvalMode],
  ["auto_pick_set", autoPick],
  ["crew_chosen", crew],
  ["agent_switched", agentSwitched],
  ["allowance_limits_set", limits],
  ["allowance_ignored", goOnAnyway],
];
