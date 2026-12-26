// What the agents wrote to each other. Their words are only shown: nothing in them can do anything.
import { timeAgo, type Run } from "../../tessera/runs.ts";
import { saidIn, type Said } from "../lib/messages.ts";
import { spriteFor } from "../lib/sprites.ts";
import { Dialog } from "../ui/Dialog.tsx";
import { Figure } from "../ui/Figure.tsx";

export function SaidList({ said, isShort = false }: { said: Said[]; isShort?: boolean }) {
  return (
    <ul className="between-list">
      {said.map(({ id, role, who, text, timestamp, reply }) => (
        <li key={id}>
          <Figure name={spriteFor(role)} size={3} />
          <div className="between-words">
            <p className="note">
              <b>{who}</b> {timeAgo(timestamp).toLowerCase()}
            </p>
            <p className={isShort ? "said is-short" : "said"}>{text}</p>
            {reply ? <p className="note">{reply}</p> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

type MessagesWindowProps = { run: Run; taskId: string | null; onClose: () => void };

export function MessagesWindow({ run, taskId, onClose }: MessagesWindowProps) {
  const index = run.plan.liveTasks?.findIndex(({ id }) => id === taskId) ?? -1;
  return (
    <Dialog
      title={index === -1 ? "Messages between the agents" : `Messages of step ${index + 1}`}
      onClose={onClose}
    >
      <p className="note">
        Agents can only tell each other things. They cannot approve work, or change what another one may do.
      </p>
      <SaidList said={saidIn(run, taskId)} />
    </Dialog>
  );
}
