// One question before something that cannot be taken back.
import { Button, Problem } from "./controls.tsx";
import { Dialog } from "./Dialog.tsx";

type AskProps = {
  title: string;
  text: string;
  yes: string;
  no: string;
  isDanger?: boolean;
  isBusy: boolean;
  problem: string | null;
  onYes: () => void;
  onClose: () => void;
};

export function Ask({ title, text, yes, no, isDanger, isBusy, problem, onYes, onClose }: AskProps) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      foot={
        <>
          <Button onClick={onClose}>{no}</Button>
          <Button look={isDanger ? "danger" : "main"} isBusy={isBusy} onClick={onYes}>
            {yes}
          </Button>
        </>
      }
    >
      <p>{text}</p>
      <div className="dialog-problem">
        <Problem>{problem}</Problem>
      </div>
    </Dialog>
  );
}
