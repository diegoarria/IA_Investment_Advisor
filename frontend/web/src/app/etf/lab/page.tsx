"use client";

// Nuvos ETF Intelligence — Fase 2B: Portfolio Lab's route shell. The real
// screen (basket builder + exposure analysis) lives in
// src/components/etf/lab/PortfolioLabScreen.tsx — this file only wires up
// the standard AppSidebar/MarketTickerBar shell, same as every other ETF
// Intelligence page.

import { useState } from "react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import PortfolioLabScreen from "@/components/etf/lab/PortfolioLabScreen";

export default function EtfLabPage() {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />
        <div className="flex-1 overflow-y-auto scrollbar-thin">
          <PortfolioLabScreen />
        </div>
      </div>
    </div>
  );
}
