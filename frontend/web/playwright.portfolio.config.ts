import { defineConfig, devices } from "@playwright/test";

// P0 cross-browser audit (2026-12-09) — Portafolio: Distribución y Antes
// de invertir ONLY. Deliberately a SEPARATE config file from
// playwright.config.ts (Nuvos Radar's own audit suite) so running this
// never touches, re-runs, or changes behavior for Radar's specs.
export default defineConfig({
  testDir: "./audit-e2e/portfolio",
  timeout: 60_000,
  retries: 0,
  workers: 1,
  reporter: [["json", { outputFile: "audit-e2e/portfolio/results.json" }], ["list"]],
  use: {
    baseURL: "http://localhost:3000",
    headless: true,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "webkit-mobile", use: { ...devices["iPhone 14"], defaultBrowserType: "webkit" } },
    { name: "chromium-mobile", use: { ...devices["Pixel 7"] } },
  ],
});
