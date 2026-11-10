/**
 * ohttp-gateway: the Oblivious HTTP gateway (RFC 9458) the wallet reaches through a third-party
 * relay. It opens each request, sends it to an allow-listed target with the API keys the bundle no
 * longer carries, and seals the answer. It never learns the client's address; the relay never
 * learns the plaintext.
 */

import { pathToFileURL } from "node:url"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"
import { parseTargets } from "./src/config.js"
import { createGateway } from "./src/gateway.js"
import { loadKeys } from "./src/keys.js"
import { jsonLog } from "./src/log.js"

async function main() {
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "ohttp-gateway",
    })
  }
  const { KEY_SEED, KEY_SEED_NEXT, TARGETS } = process.env
  if (!KEY_SEED) throw new Error("KEY_SEED is unset")
  if (!TARGETS) throw new Error("TARGETS is unset")
  const keys = await loadKeys(KEY_SEED, KEY_SEED_NEXT || undefined)
  const targets = parseTargets(TARGETS, process.env)
  const app = createGateway({ keys, targets, log: jsonLog(process.env.OBSIDION_TIER) })

  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.ohttpGateway
  const server = app.listen(port, () => {
    console.log(
      `ohttp-gateway listening on :${port}; key ids ${keys.keys
        .map((k) => k.config.keyId)
        .join(", ")}; targets ${targets.map((t) => t.name).join(", ")}`,
    )
  })
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      server.close(() => process.exit(0))
    })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    // Config errors name the field, never its value.
    console.error("Failed to start ohttp-gateway:", error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
