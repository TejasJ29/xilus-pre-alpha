// The small parts every screen uses: buttons, icons, switches, commands to copy.
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ICON_SIZE, iconPath, type IconName } from "../lib/icons.ts";

export function Icon({ name, size = 18 }: { name: IconName; size?: 9 | 18 }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox={`0 0 ${ICON_SIZE} ${ICON_SIZE}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <path d={iconPath(name)} />
    </svg>
  );
}

type ButtonProps = Omit<ComponentProps<"button">, "type" | "className"> & {
  look?: "main" | "plain" | "quiet" | "danger";
  icon?: IconName;
  isBusy?: boolean; // its request is on the way
  off?: boolean; // cannot be used now; it can still be reached, so its reason can be read out
  isIconOnly?: boolean;
};

export function Button({ look = "plain", icon, isBusy, off, isIconOnly, onClick, ...rest }: ButtonProps) {
  const isOff = off === true || isBusy === true;
  return (
    <button
      {...rest}
      type="button"
      className={`button button-${look}${isIconOnly ? " button-icon" : ""}${isBusy ? " is-busy" : ""}`}
      aria-disabled={isOff || undefined}
      onClick={(event) => {
        // The second click of a double click may land on what took the place of the first one's button.
        if (isOff || event.detail > 1) return event.preventDefault();
        onClick?.(event);
      }}
    >
      {icon ? <Icon name={icon} /> : null}
      {isIconOnly ? null : <span>{rest.children}</span>}
    </button>
  );
}

type SwitchProps = {
  label: string;
  isOn: boolean;
  isBusy?: boolean;
  isLocked?: boolean; // cannot be changed now; `note` says why. It can still be reached, to read that.
  note?: string;
  onChange: (on: boolean) => void;
};

export function Switch({ label, isOn, isBusy, isLocked, note, onChange }: SwitchProps) {
  const isOff = isBusy === true || isLocked === true;
  const id = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-disabled={isOff || undefined}
      aria-labelledby={`${id}-label`}
      aria-describedby={note ? `${id}-note` : undefined}
      className={`switch${isBusy ? " is-busy" : isLocked ? " is-locked" : ""}`}
      onClick={(event) => (isOff || event.detail > 1 ? undefined : onChange(!isOn))}
    >
      <span className="switch-box" aria-hidden="true">
        <span className="switch-tile" />
      </span>
      <span className="switch-words">
        <span id={`${id}-label`}>{label}</span>
        {note ? (
          <span id={`${id}-note`} className="note">
            {note}
          </span>
        ) : null}
      </span>
    </button>
  );
}

const COPIED_MS = 2000;

// A command the user runs in their own terminal. This page never runs it.
export function CopyCommand({ value, what }: { value: string; what: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), COPIED_MS);
  }
  return (
    <div className="command">
      <code>{value}</code>
      <button type="button" className="command-copy" onClick={copy} aria-label={`Copy the ${what} command`}>
        <Icon name={state === "copied" ? "check" : "copy"} />
      </button>
      <span role="status" className={state === "idle" ? "sr-only" : "command-said"}>
        {state === "copied" ? "Copied" : state === "failed" ? "Select it and copy it by hand" : ""}
      </span>
    </div>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  const line = useRef<HTMLParagraphElement>(null);
  // In a long window it could come below the edge, and pressing the button would seem to do nothing.
  useEffect(() => {
    line.current?.scrollIntoView({ block: "nearest" }); // no arrow: some browsers return a promise here
  }, [children]);
  return children ? (
    <p ref={line} role="alert" className="problem">
      {children}
    </p>
  ) : null;
}

export function OutsideLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="link" href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <span className="sr-only"> (opens a new tab)</span>
    </a>
  );
}
