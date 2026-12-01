import { expect, test } from "@playwright/test";
import {
  CHART_OVERFLOW_VIEWPORTS,
  measureDownloadsChartOverflow,
} from "./stats-overflow";

for (const viewport of CHART_OVERFLOW_VIEWPORTS) {
  test(`built /stats has no horizontal overflow at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      height: viewport.height,
      width: viewport.width,
    });

    await page.goto("/stats");
    await expect(
      page.getByRole("heading", { level: 1, name: "Stats" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "Downloads per day" })
    ).toBeVisible();
    await expect(page.locator("[data-slot='chart'] svg").first()).toBeVisible();
    await expect(page.locator(".text-chart-label").first()).toBeVisible();

    const overflow = await page.evaluate(measureDownloadsChartOverflow);

    expect(overflow.overflowing, JSON.stringify(overflow.overflowing)).toEqual(
      []
    );
    expect(
      overflow.clippedLabels,
      JSON.stringify(overflow.clippedLabels)
    ).toEqual([]);
    expect(overflow.labels.at(-1)?.length ?? 0).toBeGreaterThan(0);
  });
}
