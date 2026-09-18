import { readFileSync } from "node:fs"
import { inspectDesiredFrontend } from "../src/desiredPreflight.js"

try {
  const input = JSON.parse(readFileSync(process.argv[2], "utf8"))
  const result = await inspectDesiredFrontend({
    ...input,
    l1RpcUrl: process.env.DESIRED_L1_RPC_URL,
    nodeApiKey: process.env.DESIRED_AZTEC_API_KEY,
  })
  console.log(`DESIRED_PREFLIGHT=${JSON.stringify(result)}`)
} catch (error) {
  let message = error instanceof Error ? error.message : "Unknown preflight failure"
  for (const value of [process.env.DESIRED_L1_RPC_URL, process.env.DESIRED_AZTEC_API_KEY]) {
    if (value)
      message = message
        .replaceAll(value, "[redacted]")
        .replaceAll(encodeURIComponent(value), "[redacted]")
  }
  console.error(`Frontend compatibility preflight failed: ${message}`)
  process.exitCode = 1
}
