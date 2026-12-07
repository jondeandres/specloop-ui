import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { activeIndex, buildTree, headingKeys, visibleActive, type Heading, type OutlineEntry } from "./model";

export interface DocOutline {
  tree: OutlineEntry[];
  /** The highlighted entry: the active heading, or its nearest visible ancestor. */
  activeKey: string | null;
  collapsed: ReadonlySet<string>;
  toggle: (key: string) => void;
  /** Scroll the container so the heading's top sits at the container's top edge. */
  scrollTo: (key: string) => void;
}

/**
 * The outline of a rendered markdown article (R1, ADR-001..003). After each
 * render where `markdown` changed it reads the article's h1–h3 elements, rebuilds
 * the tree and prunes the collapse state to keys that still exist. A
 * rAF-throttled scroll listener on the scroll container tracks the active
 * heading (ADR-002). `scrollTo` scrolls only that container (no scrollIntoView,
 * so outer ancestors never move).
 */
export function useDocOutline(
  scrollRef: RefObject<HTMLElement>,
  articleRef: RefObject<HTMLElement>,
  markdown: string,
): DocOutline {
  const [tree, setTree] = useState<OutlineEntry[]>([]);
  const [rawActive, setRawActive] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  // Heading elements and their keys, in document order (index-aligned).
  const headings = useRef<{ keys: string[]; els: HTMLElement[] }>({ keys: [], els: [] });

  const measure = useCallback(() => {
    const container = scrollRef.current;
    const { keys, els } = headings.current;
    if (!container || els.length === 0) {
      setRawActive(null);
      return;
    }
    const top = container.getBoundingClientRect().top;
    const tops = els.map((el) => el.getBoundingClientRect().top);
    setRawActive(keys[activeIndex(tops, top)]);
  }, [scrollRef]);

  useLayoutEffect(() => {
    const article = articleRef.current;
    const els = article ? Array.from(article.querySelectorAll<HTMLElement>("h1, h2, h3")) : [];
    const list: Heading[] = els.map((el) => ({
      level: Number(el.tagName.slice(1)) as Heading["level"],
      text: (el.textContent ?? "").trim(),
    }));
    const keys = headingKeys(list);
    headings.current = { keys, els };
    setTree(buildTree(list));
    setCollapsed((prev) => {
      const alive = new Set(keys);
      const next = new Set([...prev].filter((k) => alive.has(k)));
      return next.size === prev.size ? prev : next;
    });
    measure();
  }, [articleRef, markdown, measure]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scrollRef, measure]);

  const toggle = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const scrollTo = useCallback(
    (key: string) => {
      const container = scrollRef.current;
      const { keys, els } = headings.current;
      const el = els[keys.indexOf(key)];
      if (!container || !el) return;
      // Measured at click time, so layout shifts above the heading count.
      const offset = el.getBoundingClientRect().top - container.getBoundingClientRect().top;
      container.scrollTo({ top: container.scrollTop + offset });
      measure();
    },
    [scrollRef, measure],
  );

  return { tree, activeKey: visibleActive(tree, rawActive, collapsed), collapsed, toggle, scrollTo };
}
