// A question to the Lead from the window of a decision. The answer comes in the chat, where one can go on
// asking. What is typed stays until the Lead has it.
import { useId, useRef, useState } from "react";
import { notAskedText } from "../../tessera/page-logic.ts";
import type { Run } from "../../tessera/runs.ts";
import { useDraft, useIsHere, useStudio } from "../context.ts";
import { stepTitle } from "../lib/work.ts";
import { Button, Problem } from "../ui/controls.tsx";
import { TextBox } from "../ui/TextBox.tsx";
import { Question } from "./ReviewParts.tsx";

const MAX_QUESTION = 1000;
const JUST_EXPLAIN =
  "Explain in simple words what was made, what I have to decide, and what you would choose.";

type AskLeadProps = {
  run: Run;
  taskId: string | null; // null: about the whole work
  onAsked: (chatId: string) => void;
};

export function AskLead({ run, taskId, onAsked }: AskLeadProps) {
  const { studio, state } = useStudio();
  const key = `ask ${taskId ?? run.id}`;
  const [text, setText] = useDraft(key);
  const [problem, setProblem] = useState<string | null>(null);
  const isHere = useIsHere();
  const box = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const chat = state.chats.find(({ planIds }) => planIds.includes(run.id));
  if (chat === undefined) return null; // work from before there were chats
  const chatId = chat.id;
  const isBusy = state.busy.has(key);
  const goal = run.plan.liveTasks?.find((task) => task.id === taskId)?.goal;

  async function ask() {
    const about =
      goal === undefined
        ? "About the finished work, before I bring it into my project"
        : `About the step "${stepTitle(goal)}", which waits for my decision`;
    const wish = text?.trim() || JUST_EXPLAIN;
    setProblem(null);
    const done = await studio.act(key, () =>
      studio.api.send("POST", `/api/lead-chats/${chatId}/messages`, { text: `${about}: ${wish}` }),
    );
    if (done === null) return; // on its way already
    if (!done.ok) {
      const why = notAskedText(done.reply);
      if (!isHere.current) return studio.notify(`${why} Your question is still in that window.`);
      setProblem(why);
      return box.current?.focus();
    }
    studio.drafts.delete(key);
    if (isHere.current) onAsked(chatId);
    else studio.notify("The Lead has your question. Its answer comes in the chat.", "plain");
  }

  return (
    <Question title="Not sure? Ask the Lead">
      <label className="note" htmlFor={id}>
        Write a question, or leave it empty and the Lead explains it in plain words. It answers in the chat.
      </label>
      <div className="ask-lead">
        <TextBox
          id={id}
          boxRef={box}
          className="field"
          rows={1}
          maxLength={MAX_QUESTION}
          sendsOn="enter"
          value={text ?? ""}
          onText={setText}
          onSend={() => void ask()}
        />
        <Button isBusy={isBusy} onClick={() => void ask()}>
          Ask the Lead
        </Button>
      </div>
      <Problem>{problem}</Problem>
    </Question>
  );
}
