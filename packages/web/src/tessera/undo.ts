// Undo of a merged plan: what the window says in each state, and what may be sent from it. No drawing and
// no requests here, so the rules can be tested without a browser.

export type UndoView = {
  state: "not_possible" | "needs_check" | "checking" | "waiting_for_ok" | "checks_failed" | "undone";
  candidate: string | null; // what the OK is about
  reason: string | null;
  findings: string | null;
};

export type UndoOp = "undo-check" | "undo-stop" | "undo" | "undo-anyway";
export type UndoButton = { op: UndoOp; label: string; main: boolean; off: boolean };

export type UndoScreen = {
  text: string;
  warning: string | null; // the server's own words
  isDanger: boolean; // the separate red step after failed checks
  findings: string | null;
  tick: { label: string; isOn: boolean } | null;
  close: string;
  buttons: UndoButton[];
};

const button = (op: UndoOp, label: string, main = false, off = false): UndoButton => ({
  op,
  label,
  main,
  off,
});

// The tick is remembered as the candidate it was made for, so a newer check is never ticked already.
const isTicked = (view: UndoView, ticked: string | null) =>
  view.candidate !== null && ticked === view.candidate;

export function undoScreen(view: UndoView, branch: string, ticked: string | null): UndoScreen {
  const screen: UndoScreen = {
    text: "",
    warning: view.reason,
    isDanger: false,
    findings: null,
    tick: null,
    close: "Close",
    buttons: [],
  };
  switch (view.state) {
    case "needs_check":
      return {
        ...screen,
        text: `Take this plan out of ${branch}? The app first runs your project's own checks without it. Nothing changes yet, and no AI is used.`,
        buttons: [button("undo-check", "Check without it", true)],
      };
    case "checking":
      return {
        ...screen,
        text: "Your project's checks are running without this plan. Nothing changes yet.",
        buttons: [button("undo-stop", "Stop the checks")],
      };
    case "waiting_for_ok":
      return {
        ...screen,
        text: "The checks passed. Your files go back to how they were before this plan. Later work stays. Nothing is pushed. The app cannot reverse an undo. Unfinished plans that use the same files may no longer fit.",
        buttons: [button("undo", "Undo this plan", true)],
      };
    case "checks_failed": {
      const isOn = isTicked(view, ticked);
      return {
        ...screen,
        text: "Your project's checks FAIL without this plan. Undoing it may leave your project broken.",
        isDanger: true,
        findings: view.findings,
        tick: { label: "I understand that the checks fail", isOn },
        close: "Keep the plan",
        // Checking again is for a check that failed by chance.
        buttons: [
          button("undo-check", "Check again"),
          button("undo-anyway", "Undo although the checks fail", false, !isOn),
        ],
      };
    }
    case "not_possible":
      return { ...screen, text: "The app cannot undo this plan by itself." };
    case "undone":
      return { ...screen, text: `This plan was taken out of ${branch}.` };
  }
}

// What one button sends, or null if the state on screen does not allow it. `view` is the one on screen.
export function undoRequest(
  op: string,
  view: UndoView,
  ticked: string | null,
): { path: string; body?: { candidate: string; despiteFailure?: true } } | null {
  const { state, candidate } = view;
  if (op === "undo-check" && (state === "needs_check" || state === "checks_failed")) {
    return { path: "/undo/check" };
  }
  if (op === "undo-stop" && state === "checking") return { path: "/undo/stop-check" };
  if (candidate === null) return null;
  if (op === "undo" && state === "waiting_for_ok") return { path: "/undo", body: { candidate } };
  // The only place that goes past failed checks.
  if (op === "undo-anyway" && state === "checks_failed" && isTicked(view, ticked)) {
    return { path: "/undo", body: { candidate, despiteFailure: true } };
  }
  return null;
}
