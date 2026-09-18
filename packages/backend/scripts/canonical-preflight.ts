import { readFileSync } from "node:fs"
import { inspectCanonicalCompatibility } from "../src/canonicalPreflight.js"

try {
  const result = await inspectCanonicalCompatibility({
    ...JSON.parse(readFileSync(process.argv[2], "utf8")),
    nodeApiKey: process.env.DESIRED_AZTEC_API_KEY || undefined,
  })
  console.log(`CANONICAL_PREFLIGHT=${JSON.stringify(result)}`)
} catch {
  console.error(
    "Canonical compatibility failed. Check historical artifacts, instances, source identity and ClaimFPC configuration.",
  )
  process.exitCode = 1
}
