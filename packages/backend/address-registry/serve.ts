import express from "express"
import cors from "cors"
import { existsSync, readFileSync } from "fs"
import type { ContractInfoByVersion } from "../src/deploy.types.js"
import { CONTRACT_SERVICE_VERSION, SERVICE_PORTS } from "@obsidion/core/constants"

// node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./serve.ts
// Before deploying, refresh oxide-owned addresses (fail-closed): pnpm sync — see sync-from-oxide.ts
// rsync -av -e "ssh -i ~/.ssh/aws_pixie" ./address-registry/ ubuntu@18.143.122.241:/home/ubuntu/address-registry/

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

  app.get("/oxide/sandbox.historic.json", (_req, res) => {
    const historicPath = process.env.OXIDE_SANDBOX_HISTORIC_MANIFEST_PATH || "sandbox.historic.json"
    if (!existsSync(historicPath)) {
      res.status(404).json({
        ok: false,
        error: `sandbox historic oxide manifest not found at ${historicPath}`,
      })
      return
    }
    res.type("application/json").send(readFileSync(historicPath, "utf8"))
  })

  app.get("/addresses/latest.json", (_req, res) => {
    res.json({ version: CONTRACT_SERVICE_VERSION })
  })

  app.get("/addresses/:version.json", (_req, res) => {
    res.type("application/json").send(readFileSync("deployed-contracts.json", "utf8"))
  })

  // Endpoint to expose the contract address
  app.get(`/*`, (req, res) => {
    // fetch deployed contracts from deployed-contracts.json
    const deployedContracts = JSON.parse(
      readFileSync("deployed-contracts.json", "utf8"),
    ) as ContractInfoByVersion

    res.json(deployedContracts)
  })

  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.addressRegistry
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`)
  })
}

serve()
