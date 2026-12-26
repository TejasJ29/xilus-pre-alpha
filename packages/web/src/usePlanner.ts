// Sends a goal to the server, then checks the plan every 2 seconds until the lead agent is done.
// Polling stops when the plan is no longer 'planning', when it is gone (404), when the token is
// refused (401), after 11 minutes, and when the panel goes away. After any stop the user can make a new plan.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  nextPollStep,
  parseBuildTemplates,
  POLL_LIMIT_MS,
  POLL_MS,
  pollReplyFrom,
  type PlanView,
  type PollReply,
  type PollStep,
  type TemplateChoice,
} from "./plans.ts";
import { OLD_LINK_TEXT } from "./token.ts";

const NO_TEMPLATES_TEXT = "Could not load the templates; reload the page.";

// Loads the templates once. The choice starts empty on purpose: the user picks, not us.
export function useTemplates(token: string | null) {
  const [templates, setTemplates] = useState<TemplateChoice[]>([]);
  const [templateProblem, setTemplateProblem] = useState<string | null>(null);

  useEffect(() => {
    // eslint-disable-next-line security/detect-possible-timing-attacks -- this is a null check, not a secret comparison
    if (token === null) return;
    const abort = new AbortController();
    async function load() {
      try {
        const res = await fetch("/api/templates", {
          headers: { Authorization: `Bearer ${token}` },
          signal: abort.signal,
        });
        if (res.status === 401) return setTemplateProblem(OLD_LINK_TEXT);
        const list = res.status === 200 ? parseBuildTemplates(await res.json()) : null;
        if (list === null) throw new Error("bad reply");
        setTemplates(list);
        setTemplateProblem(null);
      } catch {
        if (!abort.signal.aborted) setTemplateProblem(NO_TEMPLATES_TEXT);
      }
    }
    void load();
    return () => abort.abort();
  }, [token]);

  return { templates, templateProblem };
}

export function usePlanner(token: string | null) {
  const [plan, setPlan] = useState<PlanView | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [polling, setPolling] = useState(false); // true while we are still asking about a plan
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const deadlineRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Ends the current request and every timer. Safe to call any number of times.
  const halt = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    clearTimeout(timerRef.current);
    clearTimeout(deadlineRef.current);
  }, []);

  // Stop everything when the panel goes away.
  useEffect(() => halt, [halt]);

  const poll = useCallback(
    (planId: string, signal: AbortSignal) => {
      const startedAt = Date.now();
      setPolling(true);

      function finish(step: Extract<PollStep, { kind: "stop" }>) {
        halt();
        setPolling(false);
        // A null plan clears the "studying" state, so the Make plan button works again.
        setPlan(step.plan);
        setProblem(step.problem);
      }

      async function check() {
        let reply: PollReply;
        try {
          const res = await fetch(`/api/plans/${planId}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal,
          });
          reply = pollReplyFrom(res.status, res.status === 200 ? await res.json() : null);
        } catch {
          reply = { kind: "error" }; // a network blip; nextPollStep decides whether to go on
        }
        if (signal.aborted) return;
        if (reply.kind === "plan") setPlan(reply.plan);
        const step = nextPollStep(reply, Date.now() - startedAt);
        if (step.kind === "stop") finish(step);
        else timerRef.current = setTimeout(() => void check(), POLL_MS);
      }

      // Also a hard deadline, in case a request never comes back at all.
      deadlineRef.current = setTimeout(() => {
        const step = nextPollStep({ kind: "error" }, POLL_LIMIT_MS);
        if (step.kind === "stop") finish(step);
      }, POLL_LIMIT_MS);
      void check();
    },
    [token, halt],
  );

  const submit = useCallback(
    async (goal: string, template: string) => {
      // eslint-disable-next-line security/detect-possible-timing-attacks -- this is a null check, not a secret comparison
      if (token === null) return;
      halt();
      setPolling(false);
      const abort = new AbortController();
      abortRef.current = abort;
      setSubmitting(true);
      setProblem(null);
      try {
        const res = await fetch("/api/plans", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ goal, template }),
          signal: abort.signal,
        });
        if (res.status === 401) {
          setProblem(OLD_LINK_TEXT);
          return;
        }
        if (res.status === 409) {
          setProblem("A plan is already being made. Wait for it to finish.");
          return;
        }
        if (res.status !== 202) {
          setProblem("The server did not accept the goal. If it holds a key or password, take that out.");
          return;
        }
        const body = (await res.json()) as { planId?: unknown };
        if (typeof body.planId !== "string") throw new Error("bad reply");
        setPlan({ id: body.planId, goal, status: "planning", tasks: null, error: null });
        poll(body.planId, abort.signal);
      } catch {
        if (!abort.signal.aborted) setProblem("Could not reach the server.");
      } finally {
        setSubmitting(false);
      }
    },
    [token, poll, halt],
  );

  return { plan, submitting, problem, submit, polling };
}
