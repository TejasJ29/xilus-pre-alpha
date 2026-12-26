// A box to write in that grows with its text. Enter sends (Shift+Enter makes a new line), or only
// Ctrl+Enter where people write longer texts.
import { useLayoutEffect, useRef, type ComponentProps, type Ref } from "react";

type TextBoxProps = Omit<ComponentProps<"textarea">, "onChange" | "onSubmit" | "value"> & {
  value: string;
  sendsOn: "enter" | "ctrl-enter" | "never";
  boxRef?: Ref<HTMLTextAreaElement>;
  onText: (text: string) => void;
  onSend?: () => void;
};

function fit(box: HTMLTextAreaElement | null): void {
  if (!box || box.clientWidth === 0) return;
  box.style.height = "auto";
  box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`; // with its border
}

export function TextBox({ value, sendsOn, boxRef, onText, onSend, ...rest }: TextBoxProps) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => fit(own.current), [value]);
  // In a window that is just opening it has no width yet, and a narrower one needs more lines.
  useLayoutEffect(() => {
    const box = own.current;
    if (!box) return;
    let width = box.clientWidth;
    const watch = new ResizeObserver(() => {
      if (box.clientWidth === width) return; // only its height, for example pulled by the user
      width = box.clientWidth;
      fit(box);
    });
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  return (
    <textarea
      {...rest}
      ref={(box) => {
        own.current = box;
        if (typeof boxRef === "function") boxRef(box);
        else if (boxRef) boxRef.current = box;
      }}
      value={value}
      onChange={(event) => onText(event.target.value)}
      onKeyDown={(event) => {
        // While a word is being composed (Japanese, Chinese), Enter only accepts the word.
        if (event.key !== "Enter" || event.nativeEvent.isComposing || event.repeat) return;
        const isCtrl = event.ctrlKey || event.metaKey;
        if ((sendsOn === "enter" && !event.shiftKey) || (sendsOn === "ctrl-enter" && isCtrl)) {
          event.preventDefault();
          onSend?.();
        }
      }}
    />
  );
}
