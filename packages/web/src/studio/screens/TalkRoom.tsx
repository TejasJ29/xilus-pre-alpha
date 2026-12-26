// Plain talk with one AI. It cannot see the project and builds nothing.
import { useEffect, useMemo, useRef } from "react";
import { notSentText, TALK_LIMITS, talkItems } from "../../tessera/just-chat.ts";
import { go, useAct, useStudio } from "../context.ts";
import { AllowanceLink, Bar, SettingsLink } from "../ui/Bar.tsx";
import { Button, Problem } from "../ui/controls.tsx";
import { Conversation } from "../ui/Conversation.tsx";

export function TalkRoom({ id }: { id: string }) {
  const { studio, state } = useStudio();
  const box = useRef<HTMLTextAreaElement>(null);
  const message = useAct(`message ${id}`);
  const stopping = useAct(`stop ${id}`);
  useEffect(() => {
    studio.open({ kind: "talk", id });
    return () => studio.open(null);
  }, [studio, id]);
  const { talk } = state;
  const items = useMemo(() => (talk ? talkItems(talk) : []), [talk]);
  const last = talk?.turns.at(-1);
  async function say(text: string): Promise<boolean> {
    const done = await message.run(async ({ api }) => {
      const reply = await api.send("POST", `/api/chats/${id}/messages`, { text });
      return reply.ok ? reply : { ...reply, error: notSentText(reply) };
    });
    return done !== null;
  }

  return (
    <div className="page room">
      <Bar
        end={
          <>
            <AllowanceLink />
            <SettingsLink />
          </>
        }
      >
        <span className="bar-project">{state.talks.find((one) => one.id === id)?.title}</span>
      </Bar>
      <main id="main" tabIndex={-1} className="talk-room">
        {state.openProblem ? (
          <div className="message">
            <h1 className="headline">Not here</h1>
            <Problem>{state.openProblem}</Problem>
            <Button onClick={() => go({ screen: "home" })}>Back to Home</Button>
          </div>
        ) : talk === null ? (
          <p className="note pane-loading" role="status">
            Loading
          </p>
        ) : (
          <Conversation
            items={items}
            who="The AI"
            hint="Ask anything"
            note={TALK_LIMITS}
            isAnswering={last?.state === "answering"}
            isSending={message.isBusy}
            isStopping={stopping.isBusy}
            problem={message.problem ?? stopping.problem}
            boxRef={box}
            onSend={say}
            onStop={() => void stopping.run(({ api }) => api.send("POST", `/api/chats/${id}/stop`))}
            onButton={() => void (last && say(last.text))}
            isPressed={() => message.isBusy}
          />
        )}
      </main>
    </div>
  );
}
