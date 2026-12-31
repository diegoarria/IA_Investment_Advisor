"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Renders `children` in a portal at document.body, positioned (fixed)
 * right below `anchorRef`. Fixes a recurring bug: an absolutely-positioned
 * dropdown nested inside a scrollable `overflow-y-auto`/`overflow-hidden`
 * container gets visually clipped by that ancestor whenever the anchor
 * sits low on the page — the dropdown renders, but past the ancestor's
 * visible bounds, so it looks invisible/unscrollable (Diego, 2026-12-31:
 * Strategy Lab's ticker search and /etf/compare's selector both hit this).
 * A portal escapes the ancestor's clipping box entirely.
 */
export function DropdownPortal({
  anchorRef,
  open,
  onClose,
  children,
  maxHeight = 320,
  panelStyle,
  className,
}: {
  anchorRef: React.RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  maxHeight?: number;
  panelStyle?: React.CSSProperties;
  className?: string;
}) {
  const [rect, setRect] = useState<{ top: number; left: number; width: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    function update() {
      const el = anchorRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setRect({ top: r.bottom + 4, left: r.left, width: r.width });
    }
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    }
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [open, onClose, anchorRef]);

  if (!open || !rect || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={panelRef}
      className={className ?? "overflow-y-auto rounded-xl"}
      style={{
        position: "fixed",
        top: rect.top,
        left: rect.left,
        width: rect.width,
        maxHeight,
        zIndex: 1000,
        ...panelStyle,
      }}
    >
      {children}
    </div>,
    document.body
  );
}
