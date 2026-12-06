import * as AlertDialog from "@radix-ui/react-alert-dialog";

import { BACKDROP_CLASS, BACKDROP_STYLE, useReturnFocus } from "../components/modal";

/**
 * Confirm-on-quit dialog (R7, prototype S9): shown when the user closes the app
 * while a run is active. "Keep running" (or Esc) dismisses it; "Stop and quit"
 * stops the run and then closes the window.
 */
export default function QuitConfirmDialog({
  onKeepRunning,
  onStopAndQuit,
}: {
  onKeepRunning: () => void;
  onStopAndQuit: () => void;
}) {
  const returnFocus = useReturnFocus();
  return (
    <AlertDialog.Root open onOpenChange={(open) => !open && onKeepRunning()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={`${BACKDROP_CLASS} z-20`} style={BACKDROP_STYLE}>
          <AlertDialog.Content
            onCloseAutoFocus={returnFocus}
            data-testid="quit-confirm"
            className="w-[440px] rounded-xl border border-border bg-bg-raised p-5 shadow-pop"
          >
            <AlertDialog.Title className="mb-1.5 text-lg font-semibold">
              Stop the run and quit?
            </AlertDialog.Title>
            <AlertDialog.Description className="mb-4 text-text-2">
              The loop is running. Quitting stops it after the current iteration; Resume continues
              from where it stopped next time.
            </AlertDialog.Description>
            <div className="mt-2 flex justify-end gap-2">
              <AlertDialog.Cancel className="btn" data-testid="quit-keep">
                Keep running
              </AlertDialog.Cancel>
              <AlertDialog.Action
                className="btn btn-dan"
                data-testid="quit-stop"
                onClick={(e) => {
                  // The parent unmounts the dialog once the run is stopped.
                  e.preventDefault();
                  onStopAndQuit();
                }}
              >
                Stop and quit
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Overlay>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
