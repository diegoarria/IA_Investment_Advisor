import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./audit-e2e",
  timeout: 240_000,
  retries: 0,
  workers: 2,
  reporter: [["json", { outputFile: "audit-e2e/results.json" }], ["list"]],
  use: {
    baseURL: "http://localhost:3000",
    headless: true,
  },
});
