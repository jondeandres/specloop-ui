import mermaid from "mermaid";
import { Lock, Network, OctagonX } from "lucide-react";
import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

import DocOutline from "./outline/DocOutline";
import { useDocOutline } from "./outline/useDocOutline";
import { useTheme, type ResolvedTheme } from "./theme/ThemeProvider";

/**
 * Architecture view (R5, prototype S5). Renders `docs/design.md` as read-only
 * markdown; every ```mermaid code block is drawn as an SVG diagram. A block that
 * fails to parse/render shows an error header plus its own source, without
 * breaking the rest of the page. When design.md is missing it shows the S5 empty
 * state whose action asks the agent to produce the design (the role of
 * `/specloop:design-review`) by queueing that request in the chat.
 *
 * Like the spec viewer (R3), the markdown comes from the workspace read in
 * ProjectShell, which refetches on `workspace-changed`, so an external edit to
 * docs/design.md re-renders the view. Diagrams re-render when the theme changes
 * so their colours track the active theme (R12).
 *
 * With a design present, an outline rail of its H1–H3 headings sits left of the
 * document (R3, ADR-003); see `ArchitectureDoc`.
 */
export default function ArchitectureView({
  designMarkdown,
  onAskForDesign,
}: {
  designMarkdown: string | null;
  /** Switch to Chat and ask the agent to produce the design (R5 empty state). */
  onAskForDesign: () => void;
}) {
  if (!designMarkdown) {
    return (
      <div className="empty" data-testid="arch-empty">
        <div>
          <div className="ico">
            <Network size={22} aria-hidden="true" />
          </div>
          <h3>No design yet</h3>
          <p>
            <code>docs/design.md</code> doesn't exist. Ask the agent to produce the architecture
            and it will start the design review with you.
          </p>
          <button type="button" className="btn btn-pri" onClick={onAskForDesign}>
            <Network size={14} aria-hidden="true" />
            Ask for the design
          </button>
        </div>
      </div>
    );
  }

  return <ArchitectureDoc designMarkdown={designMarkdown} />;
}

/**
 * The rendered design (R3): `.arch` is a `rail | content` grid. The content
 * column (Read-only header + `.doc`) is the scroll container the outline hook
 * tracks; the `.doc` is its heading source. Mounted only when a design exists,
 * so the hook's scroll listener attaches to a live container. Positions are read
 * at click time, so diagrams rendering above a heading never skew a jump.
 */
function ArchitectureDoc({ designMarkdown }: { designMarkdown: string }) {
  const { resolved } = useTheme();
  const scrollRef = useRef<HTMLElement>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const outline = useDocOutline(scrollRef, docRef, designMarkdown);

  return (
    <div
      className={outline.tree.length > 0 ? "arch has-outline" : "arch"}
      data-testid="architecture-view"
    >
      <DocOutline
        tree={outline.tree}
        activeKey={outline.activeKey}
        collapsed={outline.collapsed}
        onToggle={outline.toggle}
        onSelect={outline.scrollTo}
      />
      {/* Focusable so keyboard users can scroll the document (axe
          scrollable-region-focusable) after jumping to a section from the rail. */}
      <article ref={scrollRef} className="arch-main" data-testid="arch-scroll" tabIndex={0}>
        <div className="arch-head">
          <span
            className="inline-flex items-center gap-1.5 rounded-sm bg-bg-muted px-2 py-0.5 text-xs font-medium text-text-2"
            data-testid="arch-readonly"
          >
            <Lock size={13} aria-hidden="true" />
            Read-only
          </span>
        </div>
        <div ref={docRef} className="doc">
          <Markdown
            remarkPlugins={[remarkGfm]}
            components={{
              code(props) {
                return <CodeOrMermaid {...props} theme={resolved} />;
              },
            }}
          >
            {designMarkdown}
          </Markdown>
        </div>
      </article>
    </div>
  );
}

/**
 * react-markdown renders every fenced block through `code`. A ```mermaid block
 * becomes a diagram; anything else falls through to a normal <code>.
 */
function CodeOrMermaid({
  className,
  children,
  theme,
  ...rest
}: ComponentPropsWithoutRef<"code"> & { theme: ResolvedTheme }) {
  const isMermaid = /\blanguage-mermaid\b/.test(className ?? "");
  if (isMermaid) {
    return <MermaidDiagram source={String(children).replace(/\n$/, "")} theme={theme} />;
  }
  return (
    <code className={className} {...rest}>
      {children}
    </code>
  );
}

/**
 * Draws one Mermaid source as an SVG, re-rendering when the source or theme
 * changes. A parse/render failure shows the error panel with the source instead,
 * so a bad diagram never throws out of React or hides the rest of the document.
 */
function MermaidDiagram({ source, theme }: { source: string; theme: ResolvedTheme }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  // A stable-per-mount id keeps mermaid's internal element ids unique across the
  // page (mermaid injects a throwaway node keyed on the id while measuring).
  const idRef = useRef(`mmd-${Math.random().toString(36).slice(2)}`);

  useEffect(() => {
    let cancelled = false;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: theme === "dark" ? "dark" : "neutral",
      fontFamily: "Inter, system-ui, sans-serif",
      // Without this Mermaid appends its "Syntax error in text" SVG to <body>,
      // which makes the whole document scroll (R5/R12, task 039).
      suppressErrorRendering: true,
    });
    mermaid
      .render(idRef.current, source)
      .then(({ svg }) => {
        if (cancelled) return;
        setError(null);
        if (ref.current) ref.current.innerHTML = svg;
      })
      .catch((e: unknown) => {
        // Drop any temporary node Mermaid left behind for this id (its measuring
        // div `d<id>` / iframe `i<id>`, or the svg itself) so nothing stays in <body>.
        for (const tmp of [`d${idRef.current}`, `i${idRef.current}`, idRef.current]) {
          document.getElementById(tmp)?.remove();
        }
        if (cancelled) return;
        if (ref.current) ref.current.innerHTML = "";
        // Keep the header to one line (prototype S5): Mermaid's message can be a
        // multi-line parser dump; show its first line and leave the full source
        // below. The source carries the detail the dump would repeat.
        const message = e instanceof Error ? e.message : String(e);
        setError(message.split("\n")[0].trim());
      });
    return () => {
      cancelled = true;
    };
  }, [source, theme]);

  if (error) {
    return (
      <div className="merr" data-testid="mermaid-error">
        <div className="eh">
          <OctagonX size={15} aria-hidden="true" />
          <span className="eh-msg">This diagram could not be drawn: {error}</span>
        </div>
        {/* tabIndex makes the horizontally-scrollable source reachable by keyboard. */}
        <pre className="merr-src" tabIndex={0}>
          {source}
        </pre>
      </div>
    );
  }

  // tabIndex makes the horizontally-scrollable diagram panel reachable by keyboard.
  return (
    <div
      className="mer"
      data-testid="mermaid-diagram"
      role="group"
      aria-label="Diagram"
      tabIndex={0}
      ref={ref}
    />
  );
}
