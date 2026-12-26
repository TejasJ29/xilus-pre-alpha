// Small helpers for lists in sentences.
export const listWords = (words: (string | number)[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
export const stepsText = (numbers: number[]) =>
  `step${numbers.length === 1 ? "" : "s"} ${listWords(numbers)}`;
