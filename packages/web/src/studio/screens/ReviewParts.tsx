// The parts that the review of one step and of the whole work share.
import { useId, useState, type ReactNode, type Ref } from "react";
import {
  carefulAnswer,
  changedText,
  checkLines,
  diffFiles,
  foundBy,
  HELD_BACK,
  MAX_NOTE,
  splitMarks,
  type Difference,
  type Doubt,
} from "../lib/review.ts";
import type { Checks } from "../lib/server-extras.ts";
import { TextBox } from "../ui/TextBox.tsx";

export function Question({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="question">
      <h3>{title}</h3>
      <div className="answer">{children}</div>
    </section>
  );
}

// "Passed" is all the user would see otherwise. `said`: from final-steps.ts, or null.
export function ChecksChanged({ said }: { said: { text: string; files: string[] } | null }) {
  if (said === null) return null;
  return (
    <div className="step-ask">
      <h4>The checks themselves were changed</h4>
      <p>{said.text}</p>
      <Files files={said.files} />
    </div>
  );
}

// What the user must hear about a change before saying yes: from changeWarnings in review-answers.ts.
export function Warnings({ texts }: { texts: string[] }) {
  if (texts.length === 0) return null;
  return (
    <div className="step-ask">
      <h4>Look closer at this change</h4>
      {texts.map((text) => (
        <p key={text}>{text}</p>
      ))}
    </div>
  );
}

// Whether the technical details are open. With a warning they are, unless the user closed them then. What the
// user did before there was one does not count: closed when all was well is not closed for a warning.
export function useFold(hasWarning: boolean): FoldState {
  const [chosen, setChosen] = useState<ReadonlyMap<boolean, boolean>>(new Map());
  return {
    isOpen: chosen.get(hasWarning) ?? hasWarning,
    onOpen: (isOpen) => setChosen((now) => new Map(now).set(hasWarning, isOpen)),
  };
}
export type FoldState = { isOpen: boolean; onOpen: (isOpen: boolean) => void };

// `what`: the warnings above say "in the details" and "under Technical details", so it is called that.
type FoldProps = { fold: FoldState; what: string; children: ReactNode };
export function Technical({ fold, what, children }: FoldProps) {
  return (
    <details
      className="raw"
      open={fold.isOpen}
      onToggle={(event) => {
        // React also reports the parts inside it that open and close.
        if (event.target === event.currentTarget) fold.onOpen(event.currentTarget.open);
      }}
    >
      <summary className="link">Technical details: {what}</summary>
      {children}
    </details>
  );
}

// A few names, and the rest on request.
const SHOWN = 6;
export function Files({ files, more = 0 }: { files: string[]; more?: number }) {
  const list = (names: string[]) => (
    <ul className="files">
      {names.map((name) => (
        <li key={name}>{name}</li>
      ))}
    </ul>
  );
  const rest = files.slice(SHOWN);
  return (
    <>
      {list(files.slice(0, SHOWN))}
      {rest.length > 0 ? (
        <details>
          <summary className="link note">{rest.length + more} more</summary>
          {list(rest)}
          {more > 0 ? <p className="note">and {more} that are not listed</p> : null}
        </details>
      ) : more > 0 ? (
        <p className="note">and {more} more</p>
      ) : null}
    </>
  );
}

type CheckedProps = { checks: Checks | null; isPassed: boolean; doubt: Doubt; findings?: string | null };

export function Checked({ checks, isPassed, doubt, findings }: CheckedProps) {
  const lines = checkLines(checks, isPassed);
  const found = foundBy(checks, findings);
  const careful = carefulAnswer(lines, doubt);
  return (
    <>
      {careful !== null ? (
        <p className="tone-you">{careful}</p>
      ) : lines.length > 0 ? (
        <ul className="check-lines">
          {lines.map(({ who, text, tone }) => (
            <li key={who} className={`check-${tone}`}>
              {who} <b>{text}</b>.
            </li>
          ))}
        </ul>
      ) : found === null ? (
        <p>The app has no result for it.</p>
      ) : null}
      {found ? (
        <div className="found">
          <h4>{found.title}</h4>
          {found.text === null ? (
            <p>{HELD_BACK}</p>
          ) : (
            <pre tabIndex={0} aria-label={found.title}>
              {found.text}
            </pre>
          )}
        </div>
      ) : null}
    </>
  );
}

const Line = ({ text }: { text: string }) =>
  splitMarks(text).map((part, index) => (index % 2 === 1 ? <mark key={index}>{part}</mark> : part));

export function RawDifference({ difference, fold }: { difference: Difference; fold: FoldState }) {
  const files = diffFiles(difference.text);
  return (
    <Technical fold={fold} what="every line that changes">
      {files.length === 0 ? <p className="note">{difference.text}</p> : null}
      {files.map((file, index) => (
        <details key={index} className="raw-file" open={files.length <= 3 || file.needsLook}>
          <summary>
            <span className="files">{file.path}</span> <span className="note">{changedText(file)}</span>
          </summary>
          <div className="raw-lines" tabIndex={0} role="group" aria-label={`Changes in ${file.path}`}>
            <table>
              <tbody>
                {file.lines.map((line, at) => (
                  <tr key={at} className={`line-${line.kind}`}>
                    <td className="line-sign">
                      {line.kind === "added"
                        ? "+"
                        : line.kind === "removed"
                          ? "-"
                          : line.kind === "place"
                            ? "…"
                            : ""}
                    </td>
                    <td>
                      <Line text={line.text} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ))}
    </Technical>
  );
}

type NoteProps = {
  label: string;
  value: string;
  boxRef?: Ref<HTMLTextAreaElement>;
  onText: (text: string) => void;
};

export function Note({ label, value, boxRef, onText }: NoteProps) {
  const id = useId();
  return (
    <div className="review-note">
      <label htmlFor={id}>{label}</label>
      <TextBox
        id={id}
        boxRef={boxRef}
        className="field"
        rows={3}
        maxLength={MAX_NOTE}
        sendsOn="never"
        placeholder="The prices are hard to read. Make them larger."
        value={value}
        onText={onText}
      />
    </div>
  );
}
