// The team for new work: who builds, who can be left out, and agents of your own. The rules are shared with
// the Tessera page (team.ts), and the server checks everything again.
import { useState, type FormEvent } from "react";
import {
  activeMembers,
  addAgent,
  LOCKED_REASONS,
  MAX_JOB,
  MAX_NAME,
  putBack,
  removeAgent,
  removedMembers,
  setAutoAgents,
  whyLocked,
  type Change,
  type Member,
  type Team,
} from "../../tessera/team/team.ts";
import { upToText } from "../../tessera/agents-at-once.ts";
import { useStudio } from "../context.ts";
import { spriteFor } from "../lib/sprites.ts";
import { Button, Problem, Switch } from "../ui/controls.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Figure } from "../ui/Figure.tsx";

export const memberSprite = (member: Member) => spriteFor(member.roleId ?? member.key);

type TeamDialogProps = { team: Team; onChange: (team: Team) => void; onClose: () => void };

export function TeamDialog({ team, onChange, onClose }: TeamDialogProps) {
  const { state } = useStudio();
  const [name, setName] = useState("");
  const [job, setJob] = useState("");
  const [problem, setProblem] = useState<{ field: "name" | "job" | null; error: string } | null>(null);

  function take(change: Change): boolean {
    if (!change.ok) {
      setProblem({ field: change.field, error: change.error });
      if (change.field) document.getElementById(`agent-${change.field}`)?.focus();
      return false;
    }
    setProblem(null);
    onChange(change.team);
    return true;
  }
  function add(event: FormEvent) {
    event.preventDefault();
    if (!take(addAgent(team, name, job))) return;
    setName("");
    setJob("");
    document.getElementById("agent-name")?.focus();
  }
  const invalid = (field: "name" | "job") =>
    problem?.field === field ? { "aria-invalid": true, "aria-describedby": "team-problem" } : {};

  return (
    <Dialog
      title="Your team"
      onClose={onClose}
      foot={
        <Button look="main" onClick={onClose}>
          Done
        </Button>
      }
    >
      <p className="note">{upToText(state.agentsAtOnce)}. The others wait for their turn.</p>
      <ul className="members">
        {activeMembers(team).map((member) => {
          const isFixed = member.kind === "lead" || member.kind === "reviewer";
          const locked = whyLocked(team, member);
          return (
            <li key={member.key} className="member">
              <Figure name={memberSprite(member)} size={4} />
              <div className="member-words">
                <h3>{member.name}</h3>
                <p>
                  {member.kind === "lead" || member.kind === "reviewer"
                    ? LOCKED_REASONS[member.kind]
                    : member.job}
                </p>
              </div>
              {isFixed ? null : (
                <Button
                  look="quiet"
                  aria-label={`Leave out ${member.name}`}
                  onClick={() =>
                    locked ? setProblem({ field: null, error: locked }) : take(removeAgent(team, member.key))
                  }
                >
                  Leave out
                </Button>
              )}
            </li>
          );
        })}
        {removedMembers(team).map((member) => (
          <li key={member.key} className="member">
            <Figure name={memberSprite(member)} size={4} look="dim" />
            <div className="member-words">
              <h3>{member.name}</h3>
              <p>Left out this time.</p>
            </div>
            <Button
              look="quiet"
              aria-label={`Put back ${member.name}`}
              onClick={() => take(putBack(team, member.key))}
            >
              Put back
            </Button>
          </li>
        ))}
      </ul>
      <Problem>{problem?.field === null ? problem.error : null}</Problem>
      <div className="team-auto">
        <Switch
          label="Let the Lead add agents"
          note="Up to 3 that suit the project. You see them before anything starts."
          isOn={team.autoAgents}
          onChange={(on) => take(setAutoAgents(team, on))}
        />
      </div>
      <form className="team-add" onSubmit={add}>
        <h3>Add an agent of your own</h3>
        <label htmlFor="agent-name">Name</label>
        <input
          id="agent-name"
          className="field"
          value={name}
          maxLength={MAX_NAME + 20}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
          {...invalid("name")}
        />
        <label htmlFor="agent-job">What it does</label>
        <textarea
          id="agent-job"
          className="field"
          rows={2}
          value={job}
          maxLength={MAX_JOB + 50}
          placeholder="Writes the texts in simple English."
          onChange={(event) => setJob(event.target.value)}
          {...invalid("job")}
        />
        <div id="team-problem">
          <Problem>{problem?.field ? problem.error : null}</Problem>
        </div>
        <button type="submit" className="button button-plain">
          Add this agent
        </button>
      </form>
    </Dialog>
  );
}
