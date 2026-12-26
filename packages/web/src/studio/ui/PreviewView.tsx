// What the agents made, to try out. The page in the frame was written by an agent: it has an address of its
// own and a sandbox, so it cannot reach this page.
import type { Preview } from "../lib/preview.ts";
import { Button } from "./controls.tsx";
import { Figure } from "./Figure.tsx";

// The same as SANDBOX in core/src/preview/preview-server.ts, which explains it.
const SANDBOX = "allow-scripts allow-same-origin allow-forms";

type PreviewViewProps = {
  preview: Preview | null;
  emptyText: string;
  canOpen: boolean;
  isOld: boolean; // the work has changed since it was opened
  isPhone: boolean;
  times: number; // how often it was opened, so opening it again starts the page anew
  onOpen: () => void;
};

export function PreviewView({
  preview,
  emptyText,
  canOpen,
  isOld,
  isPhone,
  times,
  onOpen,
}: PreviewViewProps) {
  if (preview === null || preview.status === "problem") {
    return (
      <div className="preview-empty">
        <Figure name="frontend" size={6} look={canOpen ? "lit" : "dim"} />
        {preview === null ? (
          <p>{canOpen ? "Try it out here. Nothing you do in it changes your project." : emptyText}</p>
        ) : (
          <p role="alert" className="problem">
            {preview.text}
          </p>
        )}
        {canOpen ? (
          <Button look={preview === null ? "main" : "plain"} onClick={onOpen}>
            {preview === null ? "Open the preview" : "Try again"}
          </Button>
        ) : null}
      </div>
    );
  }
  if (preview.status === "opening") {
    return (
      <div className="preview-empty">
        <Figure name="frontend" size={6} isWorking />
        <p role="status">Opening the preview</p>
      </div>
    );
  }
  return (
    <div className="preview">
      {isOld ? (
        <p className="preview-note tone-you">
          The work has changed since.{" "}
          <button type="button" className="link" onClick={onOpen}>
            Show the newest
          </button>
        </p>
      ) : null}
      {preview.note ? <p className="preview-note">{preview.note}</p> : null}
      <div className={`preview-stage${isPhone ? " is-phone" : ""}`}>
        <iframe
          key={`${preview.url} ${times}`}
          title="Preview of the result"
          sandbox={SANDBOX}
          referrerPolicy="no-referrer"
          src={preview.url}
        />
      </div>
    </div>
  );
}
