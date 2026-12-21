import { defineConfig } from "vitest/config"
import unitConfig from "./vitest.config"

export default defineConfig({
  ...unitConfig,
  test: {
    ...unitConfig.test,
    environment: "node",
    include: ["test/browser/scanQrCard.browser.tsx"],
    // The card renders under the shell's real stylesheet, which vitest otherwise loads as "".
    css: { include: [/shell\.css/] },
  },
})
