// What was decided about one step of a plan, in words.
import { gateTrouble } from "../run/check-steps.ts";
import { CAUSE_WORDS } from "../run/cause-words.ts";
import { noteOfFix } from "../run/fix-plan.ts";
import type { HardGateResult } from "../gate/hard-gate.ts";
import type { EventType } from "../storage/events.ts";
import { you, type Say, type Told } from "./say.ts";
import {
  agentName,
  asSentence,
  endOfOutput,
  filesInWords,
  findingsOf,
  placesInWords,
  reasonOf,
} from "./words.ts";

// Finished work that was handed in unchanged keeps what was said about it: that is no new decision.
const isRepeated = ({ savedAgain }: Record<string, unknown>) => savedAgain === true;
// The end of a whole plan has events of its own (plans.ts).
const isStep = (taskId: string | null) => taskId !== null && !taskId.startsWith("plan:");

const leadDecides: Say = ({ payload, name }) => {
  const why = reasonOf(payload.text);
  switch (payload.decision) {
    case "approve":
      return { who: "lead", what: `The Lead accepted ${name}`, why };
    case "change":
      return { who: "lead", what: `The Lead sent ${name} back`, why };
    case "ask":
      return { who: "lead", what: `The Lead left ${name} to you`, why };
    default:
      return null;
  }
};

// The Lead's own OK is a lead_decision too, with its reason.
const approved: Say = ({ payload, name }) =>
  typeof payload.commit !== "string" || payload.by === "lead" ? null : you(`You approved ${name}`);

const sentBack: Say = ({ payload: { commit, note }, name }) => {
  if (typeof commit === "string") return you(`You sent ${name} back`, reasonOf(note));
  return typeof note === "string" ? you(`You asked to fix ${name}`, reasonOf(note)) : null;
};

// The note of Fix it is saved in the same moment, right after it.
function hasNote({ event, look }: Told): boolean {
  const next = look.after(event, 3).find(({ type }) => type === "rejected" || type === "retry_waiting");
  return next?.type === "rejected" && next.payload.commit === undefined;
}

// Said only when the user pressed Try again or Fix it. The app's own new try is said by repair_planned, and one
// with another agent by agent_changed: the event before this one tells.
const newTry: Say = (told) => {
  const { event, payload, name, look } = told;
  if (typeof payload.fix !== "boolean") return null;
  // An earlier new try that the user stopped while it waited leaves only its own event.
  const cause = look.before(event, ["repair_planned", "task_blocked", "retry_waiting"]);
  if (cause?.type === "repair_planned" && cause.payload.reset !== true) return null;
  if (cause?.type === "task_blocked" && cause.payload.givenTo !== undefined) return null;
  if (!payload.fix) return you(`You asked for a new try of ${name}`);
  return hasNote(told) ? null : you(`You asked to fix ${name}`); // the note says more
};

const HANDED_OVER = /^Handed over, because /;

const givenToOther: Say = ({ payload: { from, to, by, why }, name }) => {
  if (typeof to !== "string") return null;
  const instead = typeof from === "string" ? ` instead of ${agentName(from)}` : "";
  const what = `gave ${name} to ${agentName(to)}${instead}`;
  if (by !== "app") return you(`You ${what}`);
  const reason = reasonOf(why)?.replace(HANDED_OVER, "") ?? null;
  return { who: "app", what: `The app ${what}`, why: reason === null ? null : asSentence(reason) };
};

const stopped: Say = ({ payload: { reason, secrets }, name }) => {
  if (typeof secrets === "object" && secrets !== null) {
    const where = placesInWords(secrets) ?? "it";
    const why = `There seems to be a key or password in ${where}.`;
    return { who: "checks", what: `The checks stopped ${name}`, why };
  }
  return String(reason).startsWith("the user stopped") ? you(`You stopped ${name}`) : null;
};

const notSecret: Say = ({ payload, name }) =>
  you(`You said that ${placesInWords(payload) ?? "what was found"} in ${name} is no secret`);

const reviewerRefuses: Say = ({ event, payload, name }) =>
  isStep(event.taskId) && payload.verdict === "fail" && !isRepeated(payload)
    ? { who: "reviewer", what: `The reviewer refused ${name}`, why: findingsOf(payload.findings) }
    : null;

// Why the rules of the app refused the work before its checks ran. Null: it says nothing about the work.
function refusedByRules({ outputTail, outsideFiles, moreFiles }: Record<string, unknown>): string | null {
  const said = String(outputTail);
  const files = filesInWords(outsideFiles, moreFiles) ?? "";
  if (/outside allowed_files/.test(said)) return `It changed files it may not change: ${files}.`;
  if (/^symlink or submodule/.test(said)) return `It made a link, which is not allowed: ${files}.`;
  return /key or password/.test(said) ? asSentence(reasonOf(said) ?? "") : null;
}

const checksRefuse: Say = ({ event, payload, name }) => {
  if (!isStep(event.taskId) || payload.passed !== false || isRepeated(payload)) return null;
  const what = `The checks refused ${name}`;
  if (payload.filesOk === false) {
    const why = refusedByRules(payload);
    return why === null ? null : { who: "checks", what, why };
  }
  // Checks that ran out of time or never ran to their end have refused nothing.
  const gate = { ...payload, outputTail: String(payload.outputTail ?? "") } as unknown as HardGateResult;
  if (typeof payload.exitCode !== "number" || gateTrouble(gate) !== null) return null;
  return { who: "checks", what, why: endOfOutput(payload.outputTail) };
};

const goesOn: Say = ({ event, payload, name }) =>
  payload.byUser === true && isStep(event.taskId) ? you(`You let ${name} go on`) : null;

const repaired: Say = ({ payload: { cause, how }, name }) => {
  if (typeof cause !== "string") return null; // the count began anew
  const words = CAUSE_WORDS.get(cause);
  const what = `The app decided to ${how === "recheck" ? "check" : "try"} ${name} again`;
  return { who: "app", what, why: words === undefined ? null : `Because ${words}.` };
};

const advised: Say = ({ payload, name }) => {
  const why = reasonOf(payload.text);
  return why === null ? null : { who: "lead", what: `The Lead said how to try ${name} again`, why };
};

// The steps of a plan begin with the user's OK. One that comes later is asked for on its own.
const oneMore: Say = ({ payload: { goal }, name }) => {
  const note = typeof goal === "string" ? noteOfFix(goal) : undefined;
  return note === undefined ? null : you(`You asked for one more step: ${name}`, reasonOf(note));
};

export const ABOUT_STEPS: [EventType, Say][] = [
  ["lead_decision", leadDecides],
  ["task_approved", approved],
  ["rejected", sentBack],
  ["retry_waiting", newTry],
  ["agent_changed", givenToOther],
  ["task_blocked", stopped],
  ["task_cancelled", ({ name }) => you(`You cancelled ${name}`)],
  ["secrets_allowed", notSecret],
  ["review_result", reviewerRefuses],
  ["gate_result", checksRefuse],
  ["work_resumed", goesOn],
  ["repair_planned", repaired],
  ["repair_advice", advised],
  ["task_created", oneMore],
];
