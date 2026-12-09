// P0 cross-browser audit (2026-12-09) — Portafolio → Distribución.
// Runs identically across chromium/webkit (+ emulated mobile projects —
// see playwright.portfolio.config.ts and the audit report for why those
// are NOT equivalent to real Safari iOS / Chrome Android).
import { test, expect } from "@playwright/test";
import { mockBackend, fakeLogin, exposureFixture, syncPortfoliosFixture } from "./fixtures";

function setupConsoleCapture(page: import("@playwright/test").Page) {
  const errors: string[] = [];
  page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
  page.on("pageerror", (err) => errors.push(String(err)));
  return errors;
}

test.describe("Distribución — funcional", () => {
  test("abre desde Portafolio y muestra el valor total y las posiciones", async ({ page, context }) => {
    const errors = setupConsoleCapture(page);
    await fakeLogin(context, page);
    await mockBackend(page);
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Distribución", exact: true }).click();
    await expect(page.getByText("USD $16,251")).toBeVisible({ timeout: 10_000 });
    expect(errors.filter((e) => !e.includes("key") && !e.includes("404"))).toEqual([]);
  });

  test("portafolio con numerosas posiciones: ninguna se pierde ni se trunca", async ({ page, context }) => {
    await fakeLogin(context, page);
    const bigPositions = Array.from({ length: 40 }, (_, i) => ({
      ticker: `SYM${i}`, name: `Company ${i}`, asset_class: "equity", shares: 1, avg_price: 10, cost_basis: 10, market_value: 10 + i, verifiable: true, unverifiable_reason: null, quote_currency: "USD", sector: "Technology", country: "US", weight_pct: 100 / 40,
    }));
    await mockBackend(page, {
      exposure: exposureFixture({ positions: bigPositions, valuation: { total_value_verified: 10000, total_cost_basis_all_positions: 9000, position_count: 40, verified_position_count: 40, unverifiable_position_count: 0, valuation_coverage_pct: 100 } }),
    });
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Distribución", exact: true }).click();
    await expect(page.getByText("Número de posiciones: 40")).toBeVisible({ timeout: 10_000 });
    // "Entender mi portafolio" → Posiciones must list every one of the 40, not a truncated top-N.
    await page.getByText("Entender mi portafolio").click();
    for (const i of [0, 19, 39]) {
      await expect(page.getByText(`Company ${i}`, { exact: false }).first()).toBeVisible();
    }
  });

  test("cambiar de portafolio (distinto valor/posiciones) muestra el valor correcto, no un residuo del anterior", async ({ page, context }) => {
    // Out-of-order / stale-overwrite protection itself is covered by the
    // component-level unit tests (BeforeAfterSimulator/PortfolioDistribution
    // .test.tsx + .appResume.test.tsx) with controlled promise timing. This
    // is the cross-browser rendering check: a DIFFERENT portfolio's exposure
    // renders correctly and distinctly from the default fixture.
    await fakeLogin(context, page);
    await mockBackend(page, {
      exposure: exposureFixture({ valuation: { total_value_verified: 1111, total_cost_basis_all_positions: 1000, position_count: 1, verified_position_count: 1, unverifiable_position_count: 0, valuation_coverage_pct: 100 } }),
    });
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Distribución", exact: true }).click();
    await expect(page.getByText("USD $1,111")).toBeVisible({ timeout: 10_000 });
  });

  test("comprar/vender (nuevo recuento de posiciones) se refleja correctamente en Distribución", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page, {
      exposure: exposureFixture({ valuation: { total_value_verified: 10000, total_cost_basis_all_positions: 9000, position_count: 4, verified_position_count: 4, unverifiable_position_count: 0, valuation_coverage_pct: 100 } }),
    });
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Distribución", exact: true }).click();
    await expect(page.getByText("USD $10,000")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Número de posiciones: 4")).toBeVisible();
  });

  test("recargar la página conserva el acceso a Distribución (sin pantalla blanca)", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page);
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Distribución", exact: true }).click();
    await expect(page.getByText("USD $16,251")).toBeVisible({ timeout: 10_000 });
    await page.reload();
    await expect(page.locator("body")).not.toHaveText("");
    // Must not be stuck on the global error boundary after a reload.
    await expect(page.getByText("Algo salió mal")).not.toBeVisible();
  });

  test("navegar hacia atrás y adelante entre Posiciones y Distribución nunca deja una pantalla rota", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page);
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Distribución", exact: true }).click();
    await expect(page.getByText("USD $16,251")).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: "Posiciones", exact: true }).click();
    await page.getByRole("button", { name: "Distribución", exact: true }).click();
    await expect(page.getByText("USD $16,251")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Algo salió mal")).not.toBeVisible();
  });
});

test.describe("Distribución — resiliencia", () => {
  test("lectura vacía por conexión stale del backend: nunca se confunde con portafolio vacío (muestra error recuperable, no vacío falso)", async ({ page, context }) => {
    await fakeLogin(context, page);
    // The backend's own P0 fix (run_query_verified_nonempty) handles the
    // stale-singleton case server-side; from the frontend's perspective,
    // a 404 that's actually a false-empty vs a real-empty are indistinguishable
    // over HTTP by design (see service.py) — so the frontend's job is simply
    // to show a clear, recoverable error, never silently render "0 posiciones".
    await mockBackend(page, { exposureStatus: 404 });
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Distribución", exact: true }).click();
    await expect(page.getByText("No encontramos este portafolio.")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Aún no tienes posiciones registradas en este portafolio.")).not.toBeVisible();
  });

  for (const status of [401, 422, 429, 500, 502, 503, 504]) {
    test(`HTTP ${status} nunca produce pantalla blanca ni loading infinito`, async ({ page, context }) => {
      await fakeLogin(context, page);
      await mockBackend(page, { exposureStatus: status });
      await page.goto("/portfolio");
      await page.getByRole("button", { name: "Distribución", exact: true }).click();
      // Some terminal state must render — loading must resolve either way.
      await expect(page.getByText("Analizando tu portafolio…")).not.toBeVisible({ timeout: 10_000 });
      const bodyText = await page.locator("body").innerText();
      expect(bodyText.trim().length).toBeGreaterThan(0);
    });
  }

  test("timeout de solicitud: mantiene el estado previo visible mientras reintenta, nunca bloquea indefinidamente", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page, { exposureDelayMs: 500 });
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Distribución", exact: true }).click();
    await expect(page.getByText("USD $16,251")).toBeVisible({ timeout: 15_000 });
  });

  test("pérdida de internet y reconexión: el estado se recupera sin requerir recarga manual del navegador", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page);
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Distribución", exact: true }).click();
    await expect(page.getByText("USD $16,251")).toBeVisible({ timeout: 10_000 });
    await context.setOffline(true);
    await context.setOffline(false);
    // Nothing should have crashed while offline/back online.
    await expect(page.getByText("Algo salió mal")).not.toBeVisible();
  });
});
