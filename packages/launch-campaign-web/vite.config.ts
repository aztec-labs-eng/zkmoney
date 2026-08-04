import { fileURLToPath } from "node:url"
import react from "@vitejs/plugin-react-swc"
import { defineConfig, loadEnv, type Plugin } from "vite"
import { BASIC_AUTH_CHALLENGE, checkBasicAuth } from "./lib/basicAuth.js"

// The design system is consumed from source, like web-wallet and Storybook do: instant
// HMR while iterating on UI, and no build ordering between the packages.
const WEB_DS_SRC = fileURLToPath(new URL("../design-system/src/index.ts", import.meta.url))

// Applies the same basic-auth gate as the Vercel edge middleware to the dev
// server, loading .env.local into process.env like Vercel does.
function devAuth(): Plugin {
  return {
    name: "dev-basic-auth",
    apply: "serve",
    config(config, { mode }) {
      const env = loadEnv(mode, config.root ?? process.cwd(), "")
      for (const [key, value] of Object.entries(env)) process.env[key] ??= value
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (checkBasicAuth(req.headers.authorization) === "challenge") {
          res.statusCode = 401
          res.setHeader("WWW-Authenticate", BASIC_AUTH_CHALLENGE)
          res.end("Authentication required")
          return
        }
        next()
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), devAuth()],
  resolve: {
    // Exact match only, so the design system's CSS and font subpath imports keep
    // resolving through the workspace symlink.
    alias: [{ find: /^@obsidion\/web-ds$/, replacement: WEB_DS_SRC }],
  },
  // Prebundle react with CJS interop, so design-system deps that default-import React
  // (@samasante/liquid-glass) don't hit the raw CJS file in dev. Mirrors the design system's
  // own Storybook config.
  optimizeDeps: {
    include: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
  },
})
