import express from "express"
import cors from "cors"
import { existsSync, readFileSync } from "fs"
import type { ContractInfoByVersion } from "../src/deploy.types.js"
import { CONTRACT_SERVICE_VERSION, SERVICE_PORTS } from "@obsidion/core/constants"

// node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./serve.ts
// Before deploying, refresh oxide-owned addresses (fail-closed): pnpm sync — see sync-from-oxide.ts
// rsync -av -e "ssh -i ~/.ssh/aws_pixie" ./address-registry/ ubuntu@18.143.122.241:/home/ubuntu/address-registry/

const REGISTRY_PATH = "deployed-contracts.json"
/** Sandbox addresses are per-developer deploy output, so they are kept out of the tracked ledger. */
const SANDBOX_OVERLAY_PATH = "deployed-contracts.sandbox.json"

type Json = Record<string, unknown>

function isPlainObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function deepMerge(base: Json, overlay: Json): Json {
  const out: Json = { ...base }
  for (const [key, value] of Object.entries(overlay)) {
    const existing = out[key]
    out[key] = isPlainObject(existing) && isPlainObject(value) ? deepMerge(existing, value) : value
  }
  return out
}

/** The ledger with the sandbox overlay merged over it, if a local sandbox deploy has written one. */
function readRegistry(): Json {
  const base = JSON.parse(readFileSync(REGISTRY_PATH, "utf8")) as Json
  if (!existsSync(SANDBOX_OVERLAY_PATH)) return base
  return deepMerge(base, JSON.parse(readFileSync(SANDBOX_OVERLAY_PATH, "utf8")) as Json)
}

function serve() {
  // Start Express server
  const app = express()

  // Enable CORS for all origins (needed for local development)
  app.use(cors())

  // Liveness probe; registered before the catch-all so it doesn't get shadowed.
  app.get("/health", (_req, res) => {
    res.json({ ok: true, service: "address-registry" })
  })

  app.get("/oxide/sandbox.json", (_req, res) => {
    const manifestPath = process.env.OXIDE_SANDBOX_MANIFEST_PATH || "sandbox.json"
    if (!existsSync(manifestPath)) {
      res.status(404).json({
        ok: false,
        error: `sandbox oxide manifest not found at ${manifestPath}`,
      })
      return
    }
    res.type("application/json").send(readFileSync(manifestPath, "utf8"))
  })

  app.get("/addresses/latest.json", (_req, res) => {
    res.json({ version: CONTRACT_SERVICE_VERSION })
  })

  app.get("/addresses/:version.json", (_req, res) => {
    res.json(readRegistry())
  })

  // Endpoint to expose the contract address
  app.get(`/*`, (_req, res) => {
    res.json(readRegistry() as unknown as ContractInfoByVersion)
  })

  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.addressRegistry
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`)
  })
}

serve()
