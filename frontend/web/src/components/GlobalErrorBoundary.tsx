"use client";

import React from "react";
import { apiBase } from "@/lib/apiBase";

function reportClientError(message: string, stack: string | undefined) {
  try {
    const payload = JSON.stringify({
      message,
      stack,
      url: typeof window !== "undefined" ? window.location.href : "",
      user_agent: typeof navigator !== "undefined" ? navigator.userAgent : "",
    });
    const url = `${apiBase()}/api/telemetry/client-error`;
    // sendBeacon survives the page tearing down mid-crash, which a normal
    // fetch often doesn't — this endpoint is public/unauthenticated by
    // design (see backend/app/api/routes/telemetry.py), so no headers/cookies
    // are needed for it to work even for a logged-out user.
    const sent =
      typeof navigator !== "undefined" && "sendBeacon" in navigator
        ? navigator.sendBeacon(url, new Blob([payload], { type: "application/json" }))
        : false;
    if (!sent) {
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // Reporting a crash must never itself throw.
  }
}

type Props = { children: React.ReactNode };
type State = { hasError: boolean };

// 2026-12-05 (Nuvos Radar cross-browser resilience P0): a stale chunk
// reference — the classic "deployed a new build while this tab had an
// old one open, then the user clicked a client-side link (e.g. a TabNav
// tab inside Radar)" failure — throws a real error (ChunkLoadError in
// Chromium/Firefox's wording, a generic "Loading chunk X failed"/"error
// loading dynamically imported module" phrasing in WebKit/Safari) that
// this boundary already caught and reported, but only ever offered the
// generic "recarga la página" message — the user had to notice and act
// manually. A plain reload is ALWAYS the real fix for this one error
// shape specifically (the new build's chunks are already live), so this
// detects it and reloads automatically, once — a `sessionStorage` guard
// (itself try/catch-wrapped, same storage-can-be-blocked discipline as
// lib/store.ts's safeStorage) stops a genuinely broken chunk from
// reload-looping forever if the auto-reload doesn't actually fix it.
function isStaleChunkError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("loading chunk") ||
    m.includes("chunkloaderror") ||
    m.includes("failed to fetch dynamically imported module") ||
    m.includes("error loading dynamically imported module") ||
    m.includes("importing a module script failed")
  );
}

function tryAutoReloadOnce(): boolean {
  try {
    const key = "nuvos_chunk_reload_attempted";
    if (sessionStorage.getItem(key) === "1") return false;
    sessionStorage.setItem(key, "1");
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

// Catches render errors anywhere below it in the component tree (a
// "pantalla en blanco" for the user) and reports them to the standalone
// Nuvos Sentinel monitor's client_errors feed instead of failing silently.
// Does NOT catch errors thrown by the root layout itself — see
// app/global-error.tsx for that framework-level case.
export default class GlobalErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidMount() {
    // 2026-12-06 real bug found by this component's own test (`does NOT
    // reload again for a second stale-chunk error before a clean
    // remount`): `getDerivedStateFromError` runs BEFORE this lifecycle
    // method, so when a child throws on this boundary's very first
    // mount, `this.state.hasError` is already true right here — clearing
    // the guard unconditionally wiped out the ONE-SHOT protection
    // `componentDidCatch` had just set a moment earlier, in that exact
    // same commit, defeating the whole guard for any error that happens
    // immediately. Only a mount that is NOT itself the result of this
    // error (i.e., children actually rendered — the real "tab is healthy
    // again" signal, whether that's after a reload or just a normal
    // healthy visit) should clear it.
    if (this.state.hasError) return;
    try { sessionStorage.removeItem("nuvos_chunk_reload_attempted"); } catch {}
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    reportClientError(error.message, error.stack || info.componentStack || undefined);
    if (isStaleChunkError(error.message) && tryAutoReloadOnce()) return; // page is reloading — nothing further to render
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: 24, textAlign: "center" }}>
          <p>Algo salió mal. Por favor recarga la página.</p>
        </div>
      );
    }
    return this.props.children;
  }
}
