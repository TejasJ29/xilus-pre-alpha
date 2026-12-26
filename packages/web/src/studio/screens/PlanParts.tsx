// What the steps of a plan and the window to change them share: who can do a step, and what an agent may do.
import { useEffect, useState } from "react";
import type { Fact, PlanChoices } from "../../tessera/plan-facts.ts";
import { useStudio } from "../context.ts";
import { sentence } from "../lib/connections.ts";
import { Button } from "../ui/controls.tsx";

export type Choices = { choices: PlanChoices | null; problem: string | null; again: () => void };

// Which agents a step can have, and what they may do. Null as id: not needed. Agents can be switched on and
// off meanwhile, so it is asked anew whenever `reason` changes.
export function useChoices(planId: string | null, reason?: unknown): Choices {
  const { studio } = useStudio();
  const [found, setFound] = useState<{ planId: string; choices: PlanChoices } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [times, setTimes] = useState(0);
  useEffect(() => {
    if (planId === null) return;
    let isOver = false;
    setProblem(null);
    void studio.api.get(`/api/plans/${planId}/choices`).then((reply) => {
      if (isOver) return;
      if (reply.ok) setFound({ planId, choices: reply.data as PlanChoices });
      else setProblem(reply.error);
    });
    return () => void (isOver = true);
  }, [studio, planId, reason, times]);
  return {
    choices: found?.planId === planId ? found.choices : null,
    problem,
    again: () => setTimes((now) => now + 1),
  };
}

export function Facts({ facts }: { facts: Fact[] }) {
  return facts.map(({ label, text }) => (
    <div key={label} className="fact">
      <dt>{label}</dt>
      <dd>{text}</dd>
    </div>
  ));
}

export function ChoicesMissing({ problem, again }: Pick<Choices, "problem" | "again">) {
  return problem === null ? (
    <p className="note" role="status">
      Loading what the agents may do
    </p>
  ) : (
    <div className="choices-missing">
      <p className="problem">What the agents may do could not be loaded. {sentence(problem)}</p>
      <Button onClick={again}>Try again</Button>
    </div>
  );
}
