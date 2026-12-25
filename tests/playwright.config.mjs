import { defineConfig } from "@playwright/test";

const PORT = 8790;
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mjs",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    browserName: "chromium",
    serviceWorkers: "block",
    timezoneId: "Europe/London",
    locale: "en-GB",
    reducedMotion: "reduce",
    screenshot: "only-on-failure"
  },
  webServer: {
    command: `python3 -m http.server ${PORT}`,
    cwd: "..",
    stderr: "ignore",
    url: `http://localhost:${PORT}/index.html`,
    reuseExistingServer: !process.env.CI
  }
});
