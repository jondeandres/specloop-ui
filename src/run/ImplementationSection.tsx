import { Play } from "lucide-react";

import { StatusIcon } from "../components/status/StatusPill";
import { runBanner } from "./control";
import type { StatusKey } from "../components/status/statusMap";
import type { RunState } from "./useRun";

/**
 * Literal `bg-st-*-bg` tint class per status key — written out so Tailwind emits
 * them (a template-interpolated class name would not be in the generated CSS).
 */
const BANNER_BG: Record<StatusKey, string> = {
  todo: "bg-st-todo-bg",
  in_progress: "bg-st-progress-bg",
  done: "bg-st-done-bg",
  blocked: "bg-st-blocked-bg",
  waiting: "bg-st-waiting-bg",
  checkpoint: "bg-st-checkpoint-bg",
  obsolete: "bg-st-obsolete-bg",
};

/**
 * The Implementation section body (R7). Run *control* lives in the header
 * (RunControlHeader); this renders the end-of-run banner (prototype S7d/S7e
 * `loop-stopped`, coloured per signal) and, until the activity feed and status
 * panel arrive (tasks 029/031), a short placeholder. The banner shows after a
 * run ends and stays until the next Start.
 */
export default function ImplementationSection({ state }: { state: RunState }) {
  const banner = state.ended ? runBanner(state.ended) : null;

  return (
    <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)]">
      {banner ? (
        <div
          role={state.ended?.error ? "alert" : "status"}
          data-testid="loop-stopped"
          className={`flex items-center gap-2.5 border-b border-border px-4 py-2 text-sm ${BANNER_BG[banner.key]}`}
        >
          <StatusIcon status={banner.key} />
          <p className="m-0">
            <b className="font-semibold">{banner.title}</b> {banner.detail}
          </p>
        </div>
      ) : null}
      <div className="grid place-items-center p-10 text-center text-text-3">
        <div className="max-w-sm">
          <div className="mx-auto mb-3 grid size-10 place-items-center rounded-full bg-bg-2 text-text-2">
            <Play size={18} aria-hidden="true" />
          </div>
          <p className="m-0">
            Start runs the loop from the project header: one task per iteration, each validated by
            an independent agent. The activity feed and status panel appear here.
          </p>
        </div>
      </div>
    </div>
  );
}
