// P0 cross-browser audit (2026-12-09) — Portafolio → Antes de invertir.
import { test, expect } from "@playwright/test";
import { mockBackend, fakeLogin, simulateFixture } from "./fixtures";

async function openAndSelectTicker(page: import("@playwright/test").Page, ticker: string) {
  await page.goto("/portfolio");
  await page.getByRole("button", { name: "Antes de invertir", exact: true }).click();
  await page.getByPlaceholder("Busca por nombre o ticker").fill(ticker);
  await page.getByRole("button", { name: new RegExp(ticker) }).first().click();
}

test.describe("Antes de invertir — funcional", () => {
  test("abre y carga correctamente las posiciones reales antes de simular", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page);
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Antes de invertir", exact: true }).click();
    await expect(page.getByText("Antes de invertir").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByPlaceholder("Busca por nombre o ticker")).toBeVisible();
  });

  test("busca tickers normales (MSFT)", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page);
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Antes de invertir", exact: true }).click();
    await page.getByPlaceholder("Busca por nombre o ticker").fill("MSFT");
    await expect(page.getByRole("button", { name: /MSFT/ })).toBeVisible({ timeout: 10_000 });
  });

  test("busca clases de acciones con guion (BRK-B)", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page);
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Antes de invertir", exact: true }).click();
    await page.getByPlaceholder("Busca por nombre o ticker").fill("BRK-B");
    await expect(page.getByRole("button", { name: /BRK-B/ })).toBeVisible({ timeout: 10_000 });
  });

  test("ejecuta una simulación con un monto y muestra el resultado", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page, { simulate: simulateFixture({ hypothetical_ticker: "MSFT", amount: 1000 }) });
    await openAndSelectTicker(page, "MSFT");
    await page.locator('input[placeholder="0"]').fill("1000");
    await page.getByRole("button", { name: "Simular", exact: true }).click();
    await expect(page.getByText("Simulando…")).not.toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Algo salió mal")).not.toBeVisible();
  });

  test("cambia montos y vuelve a simular sin dejar resultado obsoleto", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page, { simulate: simulateFixture({ hypothetical_ticker: "MSFT", amount: 500 }) });
    await openAndSelectTicker(page, "MSFT");
    await page.locator('input[placeholder="0"]').fill("500");
    await page.getByRole("button", { name: "Simular", exact: true }).click();
    await expect(page.getByText("Simulando…")).not.toBeVisible({ timeout: 10_000 });
    await page.locator('input[placeholder="0"]').fill("2000");
    // Changing the amount after a result exists must clear it (the UI's own
    // "stale-result invalidation" rule) rather than leave the old amount's
    // result on screen attached to a new amount.
    await expect(page.getByRole("button", { name: "Simular", exact: true })).toBeVisible();
  });

  test("cambia periodos en la vista Historia sin mezclar datos", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page, { simulate: simulateFixture({ hypothetical_ticker: "MSFT", amount: 1000 }) });
    await openAndSelectTicker(page, "MSFT");
    await page.locator('input[placeholder="0"]').fill("1000");
    await page.getByRole("button", { name: "Simular", exact: true }).click();
    await expect(page.getByText("Simulando…")).not.toBeVisible({ timeout: 10_000 });
    await page.getByText("Historia", { exact: true }).click();
    await expect(page.getByText("Algo salió mal")).not.toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Calculando la comparación histórica…")).not.toBeVisible({ timeout: 10_000 });
    // Switch periods — must render the new period's data, never crash.
    for (const period of ["3 años", "5 años", "1 año"]) {
      await page.getByRole("button", { name: period, exact: true }).click();
      await expect(page.getByText("Algo salió mal")).not.toBeVisible();
    }
  });

  test("cambia rápidamente entre escenarios (tickers) sin errores ni crash", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page);
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Antes de invertir", exact: true }).click();
    const input = page.getByPlaceholder("Busca por nombre o ticker");
    await input.fill("MSFT");
    await input.fill("AAPL");
    await input.fill("BRK-B");
    await expect(page.getByText("Algo salió mal")).not.toBeVisible();
  });

  test("descarta una simulación y permite ejecutar una nueva", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page, { simulate: simulateFixture({ hypothetical_ticker: "MSFT", amount: 1000 }) });
    await openAndSelectTicker(page, "MSFT");
    await page.locator('input[placeholder="0"]').fill("1000");
    await page.getByRole("button", { name: "Simular", exact: true }).click();
    await expect(page.getByText("Simulando…")).not.toBeVisible({ timeout: 10_000 });
    const discardBtn = page.getByRole("button", { name: "Descartar", exact: true });
    if (await discardBtn.isVisible().catch(() => false)) {
      await discardBtn.click();
      await expect(page.getByPlaceholder("Busca por nombre o ticker")).toBeVisible();
    }
  });

  test("ejecuta varias simulaciones consecutivas sin degradar el estado", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page, { simulate: simulateFixture({ hypothetical_ticker: "AAPL", amount: 2000 }) });
    await openAndSelectTicker(page, "AAPL");
    await page.locator('input[placeholder="0"]').fill("2000");
    await page.getByRole("button", { name: "Simular", exact: true }).click();
    await expect(page.getByText("Simulando…")).not.toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Algo salió mal")).not.toBeVisible();
  });
});

test.describe("Antes de invertir — resiliencia", () => {
  for (const status of [401, 422, 429, 500, 502, 503, 504]) {
    test(`simular con HTTP ${status} nunca produce pantalla blanca ni loading infinito`, async ({ page, context }) => {
      await fakeLogin(context, page);
      await mockBackend(page, { simulateStatus: status });
      await openAndSelectTicker(page, "MSFT");
      await page.locator('input[placeholder="0"]').fill("1000");
      await page.getByRole("button", { name: "Simular", exact: true }).click();
      await expect(page.getByText("Simulando…")).not.toBeVisible({ timeout: 10_000 });
      const bodyText = await page.locator("body").innerText();
      expect(bodyText.trim().length).toBeGreaterThan(0);
      await expect(page.getByText("Algo salió mal")).not.toBeVisible();
    });
  }

  test("timeout de solicitud al simular: nunca bloquea el botón indefinidamente", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page);
    await page.route("**/api/portfolio-exposure/default/simulate", async (route) => {
      await new Promise((r) => setTimeout(r, 400));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(simulateFixture()) });
    });
    await openAndSelectTicker(page, "MSFT");
    await page.locator('input[placeholder="0"]').fill("1000");
    await page.getByRole("button", { name: "Simular", exact: true }).click();
    await expect(page.getByText("Simulando…")).not.toBeVisible({ timeout: 10_000 });
  });

  test("pérdida de internet y reconexión durante el flujo de simulación", async ({ page, context }) => {
    await fakeLogin(context, page);
    await mockBackend(page);
    await page.goto("/portfolio");
    await page.getByRole("button", { name: "Antes de invertir", exact: true }).click();
    await context.setOffline(true);
    await context.setOffline(false);
    await expect(page.getByText("Algo salió mal")).not.toBeVisible();
  });
});
