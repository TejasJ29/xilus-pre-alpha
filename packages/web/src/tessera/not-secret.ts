// "Not a secret": what the window says about a finding of the secret scan, and what is sent. No drawing
// here. Only the fields below are read, so the found text itself can never reach the screen.

export type Secrets = {
  id: number; // of this finding: the user's word is about exactly this one
  places: { file: string; line: number }[];
  more: number; // places that are not listed
  canAllow: boolean;
  folder: string | null;
};

const HIDDEN =
  "For safety, the text itself is not shown. Open the file and look at that line. If it is a real key or password, close this and press Fix it.";
const ALLOWING =
  "If you say it is not a secret, the app accepts these exact values anywhere in this task, also in places not listed. Then the normal checks run.";

export function notSecretView({ places, more, canAllow, folder }: Secrets) {
  return {
    places: places.map(({ file, line }) => ({ file, line })),
    more: more > 0 ? `and ${more} more places` : null,
    folder,
    text: canAllow ? `${HIDDEN} ${ALLOWING}` : HIDDEN,
    tooMany: canAllow ? null : "There are too many to be a false alarm.",
    canAllow,
  };
}

// Null when the server would not take the user's word.
export const notSecretBody = ({ id, canAllow }: Secrets) => (canAllow ? { finding: id } : null);
