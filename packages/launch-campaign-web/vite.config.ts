import path from "node:path"
import react from "@vitejs/plugin-react-swc"
import { defineConfig, loadEnv, type Plugin } from "vite"
import { BASIC_AUTH_CHALLENGE, checkBasicAuth } from "./lib/basicAuth.js"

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
    alias: {
      // Consume the design system from source (same redirection web-wallet uses),
      // so no build step is needed for @obsidion/web-ds.
      "@obsidion/web-ds": path.resolve(__dirname, "../design-system/src/index.ts"),
    },
  },
})
