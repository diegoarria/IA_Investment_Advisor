// Portafolio → Distribución → Geografía (Mobile, 2026-12-09). This app's
// country names (backend's app/services/etf/translations.py COUNTRY_ES,
// Spanish values) mapped to world-atlas's exact `properties.name` string
// for the SAME country — verified against the real bundled topojson file
// (assets/data/world-countries-50m.json), not guessed. Kept as a pure,
// separately-testable module so a typo in this hand-copied table (19
// entries, mirrored from Web's identical table) fails a test instead of
// silently leaving a country unhighlighted on the map.
export const NAME_TO_MAP: Record<string, string> = {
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

// Anything not in the table (a country outside the app's known
// 24-country dictionary, shown untranslated/in English) is matched by
// its own name directly — world-atlas mostly uses plain English names
// too, never a fabricated or approximate match.
export function resolveMapCountryName(appCountryName: string): string {
  return NAME_TO_MAP[appCountryName] ?? appCountryName;
}
