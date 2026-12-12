import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: "test/mobile",
  testMatch: "**/*.mobile.ts",
  use: { browserName: "chromium" },
})
