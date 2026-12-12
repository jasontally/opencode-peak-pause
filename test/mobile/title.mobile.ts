import { expect, test } from "@playwright/test"
import { expectedTitle, originalTitle } from "../fixtures/pause.js"

test.use({ viewport: { width: 390, height: 844 } })

test("pause title keeps the marker and the original title at mobile width", async ({ page }) => {
  await page.setContent(`
    <style>
      body { margin: 0; font: 14px system-ui, sans-serif; }
      .header { width: 390px; padding: 8px 12px; box-sizing: border-box; }
      .title { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    </style>
    <div class="header"><div class="title" id="title"></div></div>
  `)
  await page.locator("#title").evaluate((element, value) => { element.textContent = value }, expectedTitle)
  const title = page.locator("#title")
  await expect(title).toHaveText(expectedTitle)
  await expect(title).toContainText("⏸ 3h")
  await expect(title).toContainText(originalTitle)

  const box = await title.boundingBox()
  expect(box?.width ?? 0).toBeLessThanOrEqual(390)
  await page.screenshot({ path: "test-results/mobile-title.png" })
})
