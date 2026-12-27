// OpenAI's Codex as a builder. Off until the user switches it on in Settings, and only with a model the user chose.
//
// Codex's own tools are commands: without them it could not even read a file, and what holds those commands
// back differs between computers. So it gets no tools and no folder at all. It asks the app for each file, and
// the app does the work under its own rules. codex-proof.ts says how Codex shows that this is so.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { AgentAdapter, LimitsProof, ModelOffer, ModelPick } from "./adapter.ts";
import { builderTalk, checkProofTalk, NOBODY, proofTalk, serverArgs, type Service } from "./codex-proof.ts";
import { readCodexLimits } from "./codex-limits.ts";
import { createCodexReader } from "./codex-reader.ts";
import { hideAccount } from "./hide-account.ts";

// OpenAI's own names, such as "gpt-5.5". The first character cannot make it look like an option.
const MODEL = /^[a-z0-9][\w.-]{0,60}$/i;
const MAX_MODELS = 200;

export type CodexOptions = {
  // An absolute folder of the app, made before: Codex keeps the user's sign-in for this app here, and nothing
  // of the ~/.codex that the user has for their own work is used.
  home: string;
  model?: string; // without it the user has to choose one
  // Only for tests: a pretend AI service on this computer, instead of OpenAI.
  testServer?: string;
};

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// What it writes down for itself, such as conversations, goes away with the folder of the run.
const settingsIn = (home: string) => (ownDir: string) => ({
  CODEX_HOME: home,
  CODEX_SQLITE_HOME: join(ownDir, "state"),
});
const files = () => ({ [join("state", ".keep")]: "" });

// Codex takes variables from a file ".env" beside its settings, such as another address for the AI service, and
// says nothing about it. The app never opens it.
function envFileProblem(home: string): string | null {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the app's own folder for Codex
  if (lstatSync(join(home, ".env"), { throwIfNoEntry: false }) === undefined) return null;
  return "there is a file .env in the folder codex-home of this app's data, and Codex would take settings from it; remove it, then try again";
}

const proofWith = (home: string, settings: (ownDir: string) => Record<string, string>): LimitsProof => ({
  // It never sees the project's folder, so links and settings in there do nothing.
  startsApart: true,
  followsLinks: false,
  refuses: [],
  problem: () => envFileProblem(home),
  files,
  settings: ({ ownDir }) => settings(ownDir),
  questions: [
    {
      args: serverArgs({ model: "", provider: NOBODY }),
      conversation: ({ model }) => proofTalk({ model, provider: NOBODY }),
      check: (answer, { model }) => checkProofTalk(answer, { model, provider: NOBODY }),
    },
  ],
});

// `codex debug models --bundled`: the models this version knows. It names no prices, and does not say which of
// them the user's plan holds.
export function readCodexModels(answer: string): ModelOffer[] {
  let list: unknown;
  try {
    list = (JSON.parse(answer) as Json | null)?.models;
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const ids = list.flatMap((model: unknown) =>
    isObject(model) && model.visibility === "list" && typeof model.slug === "string" && MODEL.test(model.slug)
      ? [model.slug]
      : [],
  );
  return [...new Set(ids)].slice(0, MAX_MODELS).map((id) => ({ id, price: null }));
}

const modelPickWith = (settings: (ownDir: string) => Record<string, string>): ModelPick => ({
  args: ["debug", "models", "--bundled"], // "bundled": without asking OpenAI
  files,
  settings,
  read: readCodexModels,
  isModel: (id) => MODEL.test(id),
  companyOf: () => "OpenAI",
  ownCompany: "", // it has no models that work without a sign-in
});

function testService(url: string): Service["provider"] {
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error("the test server must be on this computer");
  return { id: "control-room-test", url };
}

export function createCodexAdapter({ home, model, testServer }: CodexOptions): AgentAdapter {
  if (model !== undefined && !MODEL.test(model)) throw new Error("this is not the name of a Codex model");
  const provider = testServer === undefined ? undefined : testService(testServer);
  const settings = settingsIn(home);
  const agent = { id: "codex", name: "Codex", bestFor: "coding and page design" };
  return {
    id: "codex",
    name: "Codex",
    program: "codex",
    versionArgs: ["--version"],
    agents: [{ ...agent, model: model ?? "" }],
    signInFolder: { variable: "CODEX_HOME", path: home },
    modelPick: modelPickWith(settings),
    canThink: true,
    launch: ({ prompt, model: chosen, readOnly, images }) => {
      const service = { model: chosen, provider };
      return { args: serverArgs(service), conversation: builderTalk(service, prompt, readOnly, images) };
    },
    createReader: createCodexReader,
    planLimits: (line) => readCodexLimits(line),
    hideAccount,
    proof: proofWith(home, settings),
  };
}
