import { useSyncExternalStore } from "react";

// Same number as in studio.css: below it there is one column.
const query = window.matchMedia("(max-width: 899px)");
const subscribe = (listener: () => void) => {
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};
export const useNarrow = () => useSyncExternalStore(subscribe, () => query.matches);
