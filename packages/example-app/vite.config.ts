import { defineConfig } from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"
import resolve from "vite-plugin-resolve"
import type { PluginOption } from "vite"

const aztecVersion = "0.75.0"

export default defineConfig({
  plugins: ([
    process.env.NODE_ENV === "production"
      ? resolve({
          "@aztec/bb.js": `export * from "https://unpkg.com/@aztec/bb.js@${aztecVersion}/dist/browser/index.js"`,
        })
      : undefined,
    nodePolyfills({ protocolImports: true }),
  ].filter(Boolean)) as PluginOption[],
  base: "/",
  server: {
    port: 3000,
  },
})