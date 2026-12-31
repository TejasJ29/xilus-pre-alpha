// When to do something that costs a little, although the reasons for it come in bursts.

// Does `work` soon after it was asked for. Many wishes in a short time are one, and the most urgent one counts.
export function createPace(work: () => void): (waitMs: number) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Infinity;
  return (waitMs) => {
    const at = Date.now() + waitMs;
    if (at >= due) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(() => {
      due = Infinity;
      work();
    }, waitMs);
  };
}

const SOON_MS = 250;
const LATER_MS = 3000;
// What an agent does inside its step changes nothing of what the page shows of a plan. To look at everything again
// costs the server several calls of git for each plan, so with a busy agent that can wait.
const isInsideStep = ({ type }: { type: string }) => type === "tool_called" || type === "file_changed";

// How soon to ask for everything again after these events. None: the connection is new, so any can be missing.
export const lookAgainIn = (events: { type: string }[] = []): number =>
  events.length > 0 && events.every(isInsideStep) ? LATER_MS : SOON_MS;
