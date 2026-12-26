// The steps to install a tool or to sign in to it. The user does them; this app never runs a command from here.
import type { Guide as Steps } from "../../tessera/connectors.ts";
import type { Tool } from "../lib/connections.ts";
import { CopyCommand, OutsideLink } from "./controls.tsx";

export function Guide({
  guide,
  tool,
  hasTitle = true, // false: the words above it have said what the steps are for
}: {
  guide: Steps;
  tool: Pick<Tool, "name" | "maker">;
  hasTitle?: boolean;
}) {
  const { title, isOptional, steps, link } = guide;
  const list = (
    <>
      <ol className="guide-steps">
        {steps.map(({ text, command }) => (
          <li key={text}>
            {text}
            {command === undefined ? null : <CopyCommand value={command} what={tool.name} />}
          </li>
        ))}
      </ol>
      {link === null ? null : <OutsideLink href={link}>{`${tool.maker || tool.name}'s page`}</OutsideLink>}
    </>
  );
  // What the user does not have to do stays folded.
  return isOptional ? (
    <details className="guide">
      <summary className="link">{title}</summary>
      {list}
    </details>
  ) : (
    <div className="guide">
      {hasTitle ? <h4>{title}</h4> : null}
      {list}
    </div>
  );
}
