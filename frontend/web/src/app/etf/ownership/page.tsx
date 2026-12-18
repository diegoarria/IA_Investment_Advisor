"use client";

// Nuvos ETF Intelligence — Fase 2C: ETF Total Ownership's route shell.
// Same pattern as /etf/lab/page.tsx.

import { useState } from "react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import TotalOwnershipScreen from "@/components/etf/ownership/TotalOwnershipScreen";

export default function EtfOwnershipPage() {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />
        <div className="flex-1 overflow-y-auto scrollbar-thin">
          <TotalOwnershipScreen />
        </div>
      </div>
    </div>
  );
}
