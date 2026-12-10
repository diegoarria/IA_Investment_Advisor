"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { ComposableMap, Geographies, Geography } from "react-simple-maps";
import { ACCENT, fmtMoney, fmtPct } from "./shared";

// world-atlas's countries-50m (Natural Earth), served from this app's own
// /public (never an external CDN): the app's CSP connect-src is a closed
// allowlist (next.config.ts) that doesn't include a maps CDN, and
// confirmed live (2026-12-09) that jsdelivr/unpkg get blocked outright —
// self-hosting also means this map never depends on a third party's
// uptime. 50m resolution confirmed (fetched and inspected live) to
// include every country this app's own translation table names,
// including small ones (Hong Kong, Singapore) the coarser 110m file
// would have dropped. Loaded lazily (dynamic import, see GeographyView)
// only when this map is actually opened.
const GEO_URL = "/data/world-countries-50m.json";

// This app's country names (app/services/etf/translations.py's
// COUNTRY_ES, Spanish values) mapped to world-atlas's exact `properties.
// name` string for the SAME country — verified against the real
// countries-50m.json file, not guessed. Every entry here matches exactly
// except the one real naming difference (United States of America).
// Anything not in this table (a country outside the app's known
// 24-country dictionary, shown untranslated/in English) is matched by
// its own name directly, since world-atlas mostly uses plain English
// names too — never a fabricated or approximate match.
const NAME_TO_MAP: Record<string, string> = {
  "Estados Unidos": "United States of America",
  "Japón": "Japan",
  "Reino Unido": "United Kingdom",
  "Suiza": "Switzerland",
  "México": "Mexico",
  "Irlanda": "Ireland",
  "Francia": "France",
  "Alemania": "Germany",
  "Canadá": "Canada",
  "Países Bajos": "Netherlands",
  "Brasil": "Brazil",
  "Corea del Sur": "South Korea",
  "Taiwán": "Taiwan",
  "España": "Spain",
  "Italia": "Italy",
  "Suecia": "Sweden",
  "Dinamarca": "Denmark",
  "Singapur": "Singapore",
  "Sudáfrica": "South Africa",
};

type Row = { country: string; value: number; pct: number | null };

export default function WorldMap({ rows, currency, na, hint }: { rows: Row[]; currency: string; na: string; hint: string }) {
  const [hovered, setHovered] = useState<Row | null>(null);
  // QA pass (2026-12-09): react-simple-maps' own <Geographies> does a
  // plain, un-signaled fetch of the ~756KB topojson — confirmed live
  // (throttled connection) that this left a flat, empty box on screen
  // for well over a second with nothing to show it was loading. A small
  // prefetch here (the browser dedupes it against <Geographies>' own
  // fetch of the same URL — this isn't a second network round-trip in
  // practice) just gives us a moment to show a real spinner instead.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch(GEO_URL).then(() => { if (!cancelled) setReady(true); }).catch(() => { if (!cancelled) setReady(true); });
    return () => { cancelled = true; };
  }, []);
  const byMapName = new Map(rows.map((r) => [NAME_TO_MAP[r.country] ?? r.country, r]));
  const maxPct = Math.max(1, ...rows.map((r) => r.pct ?? 0));

  return (
    <div>
      <div className="rounded-xl overflow-hidden relative flex items-center justify-center" style={{ background: "var(--raised)", minHeight: 260 }}>
        {!ready ? (
          <Loader2 className="w-5 h-5 animate-spin" style={{ color: "var(--muted)" }} />
        ) : (
          <ComposableMap projectionConfig={{ scale: 120 }} style={{ width: "100%", height: "auto" }}>
            <Geographies geography={GEO_URL}>
              {({ geographies }: { geographies: any[] }) =>
                geographies.map((geo) => {
                  const row = byMapName.get(geo.properties.name);
                  const isHovered = hovered?.country === row?.country;
                  const baseOpacity = row && row.pct !== null ? 0.25 + (row.pct / maxPct) * 0.75 : 0;
                  return (
                    <Geography
                      key={geo.rsmKey}
                      geography={geo}
                      onMouseEnter={() => row && setHovered(row)}
                      onMouseLeave={() => setHovered(null)}
                      fill={row ? ACCENT : "var(--border)"}
                      fillOpacity={row ? (isHovered ? Math.min(1, baseOpacity + 0.15) : baseOpacity) : 0.5}
                      stroke="var(--bg)"
                      strokeWidth={0.4}
                      style={{ outline: "none", cursor: row ? "pointer" : "default" }}
                    />
                  );
                })
              }
            </Geographies>
          </ComposableMap>
        )}
      </div>
      <div className="mt-2 min-h-[44px] flex items-center">
        {hovered ? (
          <div className="flex items-center gap-2.5 rounded-xl px-3 py-2" style={{ background: "var(--raised)" }}>
            <span className="font-bold" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>{hovered.country}</span>
            <span style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{fmtPct(hovered.pct, na)} · {fmtMoney(hovered.value, currency, na)}</span>
          </div>
        ) : (
          <p style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>{hint}</p>
        )}
      </div>
    </div>
  );
}
