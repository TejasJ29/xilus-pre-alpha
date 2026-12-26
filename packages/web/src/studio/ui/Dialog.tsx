// A window over the page. The browser's own <dialog> keeps the focus inside, closes on Escape and gives the
// focus back to where it was.
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "./controls.tsx";

type DialogProps = {
  title: string;
  figure?: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
  isWide?: boolean;
  onClose: () => void;
};

export function Dialog({ title, figure, children, foot, isWide, onClose }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const cameFrom = document.activeElement;
    dialog.showModal();
    dialog.focus();
    return () => {
      dialog.close();
      // Where it was opened from may be gone by now, for example a button that has done its work.
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const back = cameFrom instanceof HTMLElement && cameFrom.isConnected ? cameFrom : null;
        (back ?? document.getElementById("main"))?.focus({ preventScroll: true });
      });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={`dialog${isWide ? " dialog-wide" : ""}`}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        // React also tells a window about the one that lies over it. Escape closes only the upper one.
        if (event.target === ref.current) closeRef.current();
      }}
      onMouseDown={(event) => {
        // Outside the window. Not the second press of the double click that opened it.
        if (event.target === ref.current && event.detail < 2) closeRef.current();
      }}
    >
      <div className="dialog-box">
        <header className="dialog-head">
          {figure}
          <h2 id={id} className="dialog-title">
            {title}
          </h2>
          <Button look="quiet" icon="close" isIconOnly aria-label="Close" onClick={onClose} />
        </header>
        <div className="dialog-body">{children}</div>
        {foot ? <footer className="dialog-foot">{foot}</footer> : null}
      </div>
    </dialog>
  );
}
