// Confirm-on-quit while a run is active (R7, prototype S9). When the user closes
// the window during a run, we intercept the close, ask for confirmation, and —
// on confirm — stop the run before letting the window go. When no run is active,
// the close proceeds normally (no dialog).

import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** A DOM event an e2e test dispatches to simulate a window close request. */
export const TEST_CLOSE_EVENT = "specloop:test-close-request";

/**
 * Wire the window close-requested handler. `isRunActive` reads the current run
 * state at close time (a ref, so the handler always sees the latest). Returns the
 * dialog's open state and the two actions. While a run is active the close is
 * prevented and `confirming` goes true; "stop and quit" runs `onStopAndQuit`
 * (stop the run) then destroys the window; "keep running" just closes the dialog.
 */
export function useQuitConfirm(
  isRunActive: () => boolean,
  onStopAndQuit: () => Promise<void>,
): {
  confirming: boolean;
  keepRunning: () => void;
  stopAndQuit: () => void;
} {
  const [confirming, setConfirming] = useState(false);
  const active = useRef(isRunActive);
  active.current = isRunActive;

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let dead = false;

    // Real window close (production) or the e2e mock: prevent it while running
    // and confirm. Only wired when the Tauri bridge is present ("__TAURI_INTERNALS__"
    // exists in the real app and when the e2e mock is installed), so plain jsdom
    // unit tests skip it and rely on the DOM test event below.
    try {
      getCurrentWindow()
        .onCloseRequested((event) => {
          if (active.current()) {
            event.preventDefault();
            setConfirming(true);
          }
        })
        .then((off) => {
          if (dead) off();
          else unlisten = off;
        })
        .catch(() => {});
    } catch {
      // No Tauri window metadata (jsdom unit tests, or the e2e IPC mock which
      // does not mock windows): the DOM test event below drives the flow.
    }

    // Test seam: a plain DOM event lets an e2e simulate the close request
    // without a native window, exercising the same confirm path.
    const onTestClose = () => {
      if (active.current()) setConfirming(true);
    };
    globalThis.addEventListener?.(TEST_CLOSE_EVENT, onTestClose);

    return () => {
      dead = true;
      unlisten?.();
      globalThis.removeEventListener?.(TEST_CLOSE_EVENT, onTestClose);
    };
  }, []);

  function keepRunning() {
    setConfirming(false);
  }

  function stopAndQuit() {
    setConfirming(false);
    void onStopAndQuit()
      .catch(() => {})
      .finally(() => {
        // Force the window closed now that the run is stopping. Guarded because
        // `getCurrentWindow()` throws without Tauri window metadata (e2e mock).
        try {
          getCurrentWindow()
            .destroy()
            .catch(() => {});
        } catch {
          /* no Tauri window (e2e): nothing to destroy */
        }
      });
  }

  return { confirming, keepRunning, stopAndQuit };
}
