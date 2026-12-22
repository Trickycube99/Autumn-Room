import { expect, test } from "@playwright/test";

test("home page renders without horizontal scroll", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Autumn Room POS Platform" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Inspect /health" })).toBeVisible();

  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));

  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
});

test("/health endpoint returns JSON status", async ({ request }) => {
  const response = await request.get("/health");
  const body = await response.json();

  expect(body).toHaveProperty("version");
  expect(body).toHaveProperty("timestamp");
  expect(body).toHaveProperty("db.status");
  expect(body).toHaveProperty("db.latencyMs");

  if (response.status() === 200) {
    expect(body.status).toBe("ok");
    expect(body.db.status).toBe("up");
  } else {
    expect(response.status()).toBe(503);
    expect(body.status).toBe("error");
    expect(body.db.status).toBe("down");
  }
});
