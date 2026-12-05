/**
 * Confirm-on-quit dialog (R7, prototype S9): shown when the user closes the app
 * while a run is active. "Keep running" dismisses it; "Stop and quit" stops the
 * run and then closes the window.
 */
export default function QuitConfirmDialog({
  onKeepRunning,
  onStopAndQuit,
}: {
  onKeepRunning: () => void;
  onStopAndQuit: () => void;
}) {
  return (
    <div
      className="absolute inset-0 z-20 grid content-start items-start justify-items-center pt-[90px]"
      style={{ background: "var(--overlay)" }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="quit-confirm-title"
        data-testid="quit-confirm"
        className="w-[440px] rounded-xl border border-border bg-bg-raised p-5 shadow-pop"
      >
        <h3 id="quit-confirm-title" className="mb-1.5 text-lg font-semibold">
          Stop the run and quit?
        </h3>
        <p className="mb-4 text-text-2">
          The loop is running. Quitting stops it after the current iteration; Resume continues from
          where it stopped next time.
        </p>
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn" data-testid="quit-keep" onClick={onKeepRunning}>
            Keep running
          </button>
          <button type="button" className="btn btn-dan" data-testid="quit-stop" onClick={onStopAndQuit}>
            Stop and quit
          </button>
        </div>
      </div>
    </div>
  );
}
