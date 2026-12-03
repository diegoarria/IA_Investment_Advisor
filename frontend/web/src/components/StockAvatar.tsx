"use client";

import { useState } from "react";

interface StockAvatarProps {
  ticker: string;
  logoUrl?: string | null;
  size?: "sm" | "md" | "lg";
  // Exact pixel size — overrides `size` (used by the redesigned Screener
  // Semanal / Nuvos Radar screens to match mobile's avatar sizes).
  px?: number;
}

export default function StockAvatar({ ticker, logoUrl, size = "md", px }: StockAvatarProps) {
  const initials = ticker.slice(0, 2).toUpperCase();
  const clean = ticker.replace(".", "-");

  const sources = [
    ...(logoUrl ? [logoUrl] : []),
    `https://assets.parqet.com/logos/symbol/${clean}?format=svg`,
  ];
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const activeSrc = sources.find((s) => !failed.has(s));

  const sizeClass =
    size === "sm" ? "w-8 h-8 text-xs" :
    size === "lg" ? "w-12 h-12 text-base" :
    "w-10 h-10 text-sm";

  const paddingClass =
    size === "sm" ? "p-1" :
    size === "lg" ? "p-2" :
    "p-1.5";
  // Diego, 2026-12-02: "los logos deben ocupar todo el espacio grande, no
  // quiero eso amarillo que rodea los logos" — the real logo image now
  // fills the circle edge-to-edge (no inner padding shrinking it down),
  // same visual contract across every screen that passes `px` (the Radar
  // phase headers' colored tint ring around this component is removed
  // separately, at each of those call sites). The small `sizeClass`/
  // `paddingClass` path (size="sm"/"md"/"lg", used elsewhere in the app —
  // watchlist rows, portfolio tables, etc.) is unchanged; this only
  // affects the exact-pixel `px` path Radar uses.
  const pxStyle = px
    ? { width: px, height: px, fontSize: Math.round(px * 0.32) }
    : undefined;

  if (activeSrc) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={activeSrc}
        alt={ticker}
        className={`${px ? "" : `${sizeClass} ${paddingClass}`} rounded-full object-contain shrink-0`}
        style={{ background: "var(--raised)", ...(px ? {} : { border: "1px solid var(--border)" }), ...pxStyle }}
        onError={() => setFailed((prev) => new Set([...prev, activeSrc]))}
      />
    );
  }
  return (
    <div
      className={`${px ? "" : sizeClass} rounded-full flex items-center justify-center font-black shrink-0`}
      style={{ background: "rgba(0,168,94,0.14)", color: "var(--accent-l)", ...(pxStyle ? { width: px, height: px, fontSize: pxStyle.fontSize } : {}) }}
    >
      {initials}
    </div>
  );
}
