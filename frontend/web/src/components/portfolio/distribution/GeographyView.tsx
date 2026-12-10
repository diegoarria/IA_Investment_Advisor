"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import type { TFunction } from "i18next";
import { Globe2, Info, Loader2 } from "lucide-react";
import { DistributionRow, SectionHeading, ModeSwitch, fmtPct, ACCENT } from "./shared";
import { ExpandableSection } from "@/components/ui/ExpandableSection";

// QA pass (2026-12-09): the ~756KB topojson fetch (WorldMap's own
// internal load, after this module import resolves) can take noticeably
// longer than the module download itself — confirmed live: without a
// visible loading state, switching to Mapa mode showed a flat, empty box
// for well over a second on a throttled connection, with nothing to tell
// the user it was still loading. This spinner covers the module-import
// gap; WorldMap.tsx itself has the matching one for the topojson fetch.
function MapLoadingPlaceholder() {
  return (
    <div className="h-[260px] flex items-center justify-center">
      <Loader2 className="w-5 h-5 animate-spin" style={{ color: "var(--muted)" }} />
    </div>
  );
}

// Lazy-loaded, client-only — react-simple-maps touches the DOM directly
// and the topojson fetch has no reason to happen until the user actually
// opens the map mode.
const WorldMap = dynamic(() => import("./WorldMap"), { ssr: false, loading: MapLoadingPlaceholder });

type CountryRow = { country: string; value: number; pct_of_asset_class_value: number | null; methodology: "equity_domicile" | "etf_underlying" };

type Props = {
  byCountry: CountryRow[];
  etfCoveragePct: number | null;
  equityCoveragePct: number | null;
  nonApplicableValue: number;
  currency: string;
  na: string;
  t: TFunction;
};

// Fase 5A/5B: ETF underlying exposure and equity domicile are two
// DIFFERENT denominators (one is % of the ETF-classified value, the
// other % of equity-classified value) — never summed or compared
// against each other's percentage as if they shared a base.
//
// QA pass (2026-12-09): map mode renders exactly ONE <WorldMap> at a
// time (a dataset sub-switch picks which rows color it), never two
// stacked instances — react-simple-maps' <Geographies> does a plain,
// uncached `fetch()` per mounted instance (confirmed in its own compiled
// source), so two simultaneous maps meant fetching AND re-parsing the
// same 756KB topojson file twice on every render of this view.
function CountrySection({ title, coverageLabel, rows, currency, na }: {
  title: string; coverageLabel: string; rows: CountryRow[]; currency: string; na: string;
}) {
  const sorted = [...rows].sort((a, b) => b.value - a.value);
  if (sorted.length === 0) {
    return (
      <div className="mb-6">
        <p className="font-black uppercase tracking-wide mb-1.5" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{title} · {coverageLabel}</p>
        <p style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{na}</p>
      </div>
    );
  }
  return (
    <div className="mb-6">
      <p className="font-black uppercase tracking-wide mb-1.5" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{title} · {coverageLabel}</p>
      <div className="divide-y" style={{ borderColor: "var(--border)" }}>
        {sorted.map((row) => (
          <DistributionRow key={row.country} label={row.country} pct={row.pct_of_asset_class_value} value={row.value} currency={currency} na={na} />
        ))}
      </div>
    </div>
  );
}

export default function GeographyView({ byCountry, etfCoveragePct, equityCoveragePct, nonApplicableValue, currency, na, t }: Props) {
  const [mode, setMode] = useState<"list" | "map">("list");
  const etfRows = byCountry.filter((r) => r.methodology === "etf_underlying");
  const equityRows = byCountry.filter((r) => r.methodology === "equity_domicile");
  // Map mode shows exactly ONE dataset at a time — defaults to whichever
  // one actually has rows (never a blank map when only one side has data).
  const [mapDataset, setMapDataset] = useState<"etf" | "equity">(etfRows.length > 0 ? "etf" : "equity");
  const activeMapRows = mapDataset === "etf" ? etfRows : equityRows;
  const activeMapLabel = mapDataset === "etf" ? t("portfolio.distribution.geography.etfUnderlyingLabel") : t("portfolio.distribution.geography.equityDomicileLabel");
  const activeMapCoverage = mapDataset === "etf" ? etfCoveragePct : equityCoveragePct;

  return (
    <div>
      <SectionHeading icon={<Globe2 className="w-4 h-4" style={{ color: ACCENT }} />} title={t("portfolio.distribution.geography.title")} />

      <ModeSwitch
        value={mode}
        onChange={setMode}
        options={[
          { key: "list", label: t("portfolio.distribution.positions.modeList") },
          { key: "map", label: t("portfolio.distribution.geography.modeMap") },
        ]}
      />

      {mode === "list" ? (
        <>
          <CountrySection
            title={t("portfolio.distribution.geography.etfUnderlyingLabel")}
            coverageLabel={fmtPct(etfCoveragePct, na)}
            rows={etfRows}
            currency={currency}
            na={na}
          />
          <CountrySection
            title={t("portfolio.distribution.geography.equityDomicileLabel")}
            coverageLabel={fmtPct(equityCoveragePct, na)}
            rows={equityRows}
            currency={currency}
            na={na}
          />
        </>
      ) : (
        <div className="mb-6">
          <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
            <p className="font-black uppercase tracking-wide" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{activeMapLabel} · {fmtPct(activeMapCoverage, na)}</p>
            <ModeSwitch
              value={mapDataset}
              onChange={setMapDataset}
              options={[
                { key: "etf", label: t("portfolio.distribution.geography.etfUnderlyingShort") },
                { key: "equity", label: t("portfolio.distribution.geography.equityDomicileShort") },
              ]}
            />
          </div>
          {activeMapRows.length === 0 ? (
            <p style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{na}</p>
          ) : (
            <WorldMap
              rows={activeMapRows.map((r) => ({ country: r.country, value: r.value, pct: r.pct_of_asset_class_value }))}
              currency={currency}
              na={na}
              hint={na}
            />
          )}
        </div>
      )}

      {nonApplicableValue > 0 && (
        <p className="mb-3 flex items-start gap-1.5" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>
          <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          {t("portfolio.distribution.geography.nonApplicableNote", { amount: `${currency} $${nonApplicableValue.toLocaleString(undefined, { maximumFractionDigits: 0 })}` })}
        </p>
      )}

      <ExpandableSection title={t("portfolio.distribution.geography.whatThisMeansToggle")}>
        <p className="leading-relaxed" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{t("portfolio.distribution.geography.methodologyNote")}</p>
      </ExpandableSection>
    </div>
  );
}
