import { feature } from "topojson-client";
import { NAME_TO_MAP, resolveMapCountryName } from "./worldMapCountryNames";

const world = require("../../assets/data/world-countries-50m.json");

function realCountryNames(): Set<string> {
  const geo: any = feature(world as any, (world as any).objects.countries);
  return new Set(geo.features.map((f: any) => f.properties.name as string));
}

describe("worldMapCountryNames", () => {
  it("maps every app country name to a name that actually exists in the bundled topojson", () => {
    const real = realCountryNames();
    for (const [appName, mapName] of Object.entries(NAME_TO_MAP)) {
      expect(real.has(mapName)).toBe(true);
      if (!real.has(mapName)) {
        throw new Error(`"${appName}" -> "${mapName}" is not a real world-atlas country name`);
      }
    }
  });

  it("falls back to the original name when there is no table entry", () => {
    expect(resolveMapCountryName("Argentina")).toBe("Argentina");
  });

  it("resolves a translated name through the table", () => {
    expect(resolveMapCountryName("Estados Unidos")).toBe("United States of America");
  });
});
