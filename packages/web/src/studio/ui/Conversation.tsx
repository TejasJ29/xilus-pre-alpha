// A conversation: what was said, and the box to answer in. Used for the Lead and for plain talk.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  announcement,
  MAX_CHAT_TEXT,
  type ChatButton,
  type ChatItem,
  type PlanCard,
} from "../../tessera/chat.ts";
import { chatWords } from "../lib/connections.ts";
import { Button, Problem } from "./controls.tsx";
import { Figure } from "./Figure.tsx";
import { TextBox } from "./TextBox.tsx";

type ConversationProps = {
  items: ChatItem[];
  who: string; // "The Lead"
  hint: string;
  note?: string; // what one should know all the time
  isAnswering: boolean;
  isSending: boolean;
  isStopping: boolean;
  problem: string | null;
  boxRef: RefObject<HTMLTextAreaElement | null>;
  toEndAfter?: number; // when it changes, the newest words come into view
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
  onButton?: (button: ChatButton) => void;
  isPressed?: (button: ChatButton) => boolean; // its request is on the way
  problemOf?: (button: ChatButton) => string | null;
  plan?: (card: PlanCard) => ReactNode;
};

const NEAR = 80; // pixels from the end that still count as "reading the newest"

export function Conversation(props: ConversationProps) {
  const { items, who, isAnswering, isSending, onSend, boxRef, toEndAfter } = props;
  const list = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);
  const [isAway, setIsAway] = useState(false);
  const [text, setText] = useState("");

  const toEnd = () => {
    const box = list.current;
    if (box) box.scrollTop = box.scrollHeight;
  };
  useLayoutEffect(() => {
    isAtEnd.current = true;
    toEnd();
  }, [toEndAfter]);
  // New words come into view, but only for somebody who was reading the newest ones.
  useLayoutEffect(() => {
    if (isAtEnd.current) toEnd();
  }, [items]);
  useEffect(() => {
    const box = list.current;
    if (!box) return;
    const watch = new ResizeObserver(() => isAtEnd.current && toEnd());
    watch.observe(box);
    return () => watch.disconnect();
  }, []);

  async function send(value: string, isTyped: boolean) {
    if (value.trim() === "" || isAnswering || isSending) return;
    isAtEnd.current = true;
    const isSent = await onSend(value.trim());
    // What was typed stays when it did not arrive, or when more was typed meanwhile.
    if (isSent && isTyped) setText((now) => (now === value ? "" : now));
  }

  return (
    <div className="talk">
      <div
        ref={list}
        className="talk-list"
        role="log"
        aria-label={`Conversation with ${who}`}
        aria-live="off"
        tabIndex={0}
        onScroll={({ currentTarget: box }) => {
          isAtEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR;
          setIsAway(!isAtEnd.current);
        }}
      >
        {items.map((item) => (
          <Item key={item.key} item={item} {...props} onChoice={(choice) => void send(choice, false)} />
        ))}
      </div>
      <p className="sr-only" role="status">
        {announcement(items)
          .replace(/^Lead:/, `${who}:`)
          .replace("The Lead is", `${who} is`)}
      </p>
      <div className="talk-foot">
        <div className="talk-lead">
          <Figure name="lead" size={4} isWorking={isAnswering} />
          {isAnswering ? <p>{who} is thinking</p> : null}
          {isAway ? (
            <Button look="quiet" icon="down" onClick={toEnd}>
              Newest
            </Button>
          ) : null}
        </div>
        <div className="composer cut talk-composer">
          <TextBox
            aria-label={`Write to ${who}`}
            boxRef={boxRef}
            rows={1}
            value={text}
            maxLength={MAX_CHAT_TEXT}
            sendsOn="enter"
            placeholder={props.hint}
            onText={setText}
            onSend={() => void send(text, true)}
          />
          {isAnswering ? (
            <Button
              icon="stop"
              isIconOnly
              aria-label="Stop the answer"
              isBusy={props.isStopping}
              onClick={props.onStop}
            />
          ) : (
            <Button
              look="main"
              icon="send"
              isIconOnly
              aria-label="Send"
              isBusy={isSending}
              off={text.trim() === ""}
              onClick={() => void send(text, true)}
            />
          )}
        </div>
        <Problem>{props.problem}</Problem>
        {props.note ? <p className="note talk-note">{props.note}</p> : null}
      </div>
    </div>
  );
}

type ItemProps = ConversationProps & { item: ChatItem; onChoice: (choice: string) => void };

function Item({ item, onChoice, isSending, onButton, isPressed, problemOf, plan }: ItemProps) {
  const press = (button: ChatButton) => (
    <Button
      key={button.op}
      look={button.main ? "main" : "plain"}
      isBusy={isPressed?.(button)}
      onClick={() => onButton?.(button)}
    >
      {button.label}
    </Button>
  );
  switch (item.kind) {
    case "user":
      return (
        <div className="said-user cut">
          <span className="sr-only">You: </span>
          <p className="said">{item.text}</p>
        </div>
      );
    case "lead":
      return (
        <div className="said-lead">
          <p className="said">{item.text}</p>
          {item.choices.length > 0 ? (
            <ul className="choices" aria-label="Answers to choose from">
              {item.choices.map((choice) => (
                <li key={choice}>
                  <button
                    type="button"
                    className="choice"
                    aria-disabled={isSending || undefined}
                    onClick={(event) => (event.detail > 1 ? undefined : onChoice(choice))}
                  >
                    {choice}
                  </button>
                </li>
              ))}
              <li className="note">Or write your own answer below.</li>
            </ul>
          ) : null}
        </div>
      );
    case "problem":
      return (
        <div className="said-problem">
          <p className="said">{chatWords(item.text)}</p>
          {item.buttons.length > 0 ? <div className="buttons">{item.buttons.map(press)}</div> : null}
        </div>
      );
    case "fix":
      return (
        <div className="chat-card cut">
          <h3>What an agent would correct</h3>
          <p className="said">{item.note}</p>
          {item.button ? (
            <>
              <div className="buttons">{press(item.button)}</div>
              <Problem>{problemOf?.(item.button)}</Problem>
            </>
          ) : (
            <p className="note">This is settled, or it cannot be corrected any more.</p>
          )}
        </div>
      );
    case "plan":
      return plan?.(item.card) ?? null;
    case "answering":
      return null; // the figure above the box shows it
  }
}
