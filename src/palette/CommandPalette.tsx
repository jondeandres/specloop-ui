import * as Dialog from "@radix-ui/react-dialog";
import { Command as Cmdk } from "cmdk";
import {
  FileText,
  Folder,
  Home,
  ListChecks,
  MessageSquare,
  Monitor,
  Moon,
  Network,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Square,
  Sun,
  type LucideIcon,
} from "lucide-react";

import { fuzzyMatch } from "./fuzzy";
import type { Command, CommandIcon } from "./commands";
import { BACKDROP_CLASS, BACKDROP_STYLE, useReturnFocus } from "../components/modal";

/** The lucide icon for each command icon key (prototype `ic(...)`). */
const ICONS: Record<CommandIcon, LucideIcon> = {
  chat: MessageSquare,
  file: FileText,
  arch: Network,
  tasks: ListChecks,
  impl: Play,
  home: Home,
  folder: Folder,
  play: Play,
  stop: Square,
  sync: RefreshCw,
  plus: Plus,
  settings: Settings,
  light: Sun,
  dark: Moon,
  system: Monitor,
};

/**
 * cmdk filter over the registry's fuzzy matcher: each item's keyword is its
 * "group label" text; a match keeps the item (registry order is preserved, as
 * every match scores the same).
 */
function filterCommand(_value: string, search: string, keywords?: string[]): number {
  const q = search.trim();
  if (!q) return 1;
  return fuzzyMatch(q, (keywords ?? []).join(" ")) ? 1 : 0;
}

/** Group the commands in registry order. */
function groupCommands(commands: Command[]): { name: string; items: Command[] }[] {
  const groups: { name: string; items: Command[] }[] = [];
  for (const command of commands) {
    const last = groups[groups.length - 1];
    if (last && last.name === command.group) last.items.push(command);
    else groups.push({ name: command.group, items: [command] });
  }
  return groups;
}

/**
 * The command palette dialog (R13, prototype S8, ADR-009): cmdk inside a Radix
 * Dialog, driven entirely by the registry it is given. The input fuzzy-filters,
 * ↑/↓ move the selection and Enter runs it; Esc or a click on the backdrop
 * closes it, and Radix returns focus to where it was. Unavailable commands stay
 * listed but disabled, with their reason on the right.
 */
export default function CommandPalette({
  commands,
  onClose,
}: {
  commands: Command[];
  /** Close the palette (also used after a command runs). */
  onClose: () => void;
}) {
  const returnFocus = useReturnFocus();

  function run(command: Command) {
    if (!command.available.enabled) return;
    command.run();
    onClose();
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay
          data-testid="palette-overlay"
          className={`${BACKDROP_CLASS} z-30`}
          style={BACKDROP_STYLE}
        >
          <Dialog.Content
            aria-label="Command palette"
            onCloseAutoFocus={returnFocus}
            aria-describedby={undefined}
            data-testid="command-palette"
            className="w-[600px] overflow-hidden rounded-xl border border-border bg-bg-raised shadow-pop"
          >
            <Dialog.Title className="sr-only">Command palette</Dialog.Title>
            <Cmdk label="Search commands" filter={filterCommand}>
              <Cmdk.Input
                placeholder="Type a command or search…"
                className="w-full border-0 border-b border-border bg-transparent px-4 py-3.5 text-lg outline-none"
              />
              <Cmdk.List
                label="Commands"
                data-testid="palette-results"
                className="max-h-[360px] overflow-auto p-1.5"
              >
                <Cmdk.Empty className="m-0 p-3 text-text-3">No matching commands.</Cmdk.Empty>
                {groupCommands(commands).map((group) => (
                  <Cmdk.Group
                    key={group.name}
                    heading={
                      <span className="mx-2.5 mb-1 mt-2 block text-xs font-medium text-text-3">
                        {group.name}
                      </span>
                    }
                  >
                    {group.items.map((c) => {
                      const Icon = ICONS[c.icon];
                      const reason = c.available.enabled ? null : c.available.reason;
                      return (
                        <Cmdk.Item
                          key={c.id}
                          value={c.id}
                          keywords={[`${c.group} ${c.label}`]}
                          disabled={!c.available.enabled}
                          onSelect={() => run(c)}
                          data-testid="palette-item"
                          data-command={c.id}
                          className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 data-[selected=true]:bg-accent data-[selected=true]:text-accent-fg data-[disabled=true]:cursor-not-allowed data-[disabled=true]:text-text-3"
                        >
                          <Icon size={16} aria-hidden="true" className="shrink-0" />
                          <span className="flex-1">{c.label}</span>
                          {reason ? (
                            <span data-testid="palette-reason" className="text-xs text-text-3">
                              {reason}
                            </span>
                          ) : null}
                        </Cmdk.Item>
                      );
                    })}
                  </Cmdk.Group>
                ))}
              </Cmdk.List>
            </Cmdk>
            <div className="flex gap-3.5 border-t border-border px-3.5 py-2 text-xs text-text-3">
              <span>
                <kbd>↑</kbd> <kbd>↓</kbd> move
              </span>
              <span>
                <kbd>↵</kbd> run
              </span>
              <span>
                <kbd>Esc</kbd> close
              </span>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
