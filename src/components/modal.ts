import { useRef } from "react";

/**
 * Backdrop of the prototype's centred modal (`.ov` + `.dlg`). The Radix dialog
 * content sits inside it, so the grid keeps the dialog at the top centre.
 */
export const BACKDROP_CLASS =
  "fixed inset-0 grid content-start items-start justify-items-center pt-[90px]";
export const BACKDROP_STYLE = { background: "var(--overlay)" } as const;

/**
 * Our dialogs are opened by app state (⌘K, a close request, a row action), not
 * by a Radix `Trigger`, so Radix has nothing to refocus on close. This captures
 * the element focused when the dialog mounts and returns focus to it: pass the
 * result as the content's `onCloseAutoFocus`.
 */
export function useReturnFocus(): (event: Event) => void {
  const previous = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  return (event) => {
    event.preventDefault();
    previous.current?.focus();
  };
}
