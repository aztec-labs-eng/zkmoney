import { readdirSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
export const suites = JSON.parse(readFileSync(new URL("./suites.json", import.meta.url), "utf8"))

export function validateSuites(entries = suites) {
  const files = [
    ...readdirSync(resolve(root, "packages/web-wallet/e2e"), { recursive: true })
      .filter((p) => p.endsWith(".spec.ts"))
      .map((p) => `playwright:${p}`),
    ...readdirSync(resolve(root, "packages/sdk/test/sandbox"))
      .filter((p) => p.endsWith(".relayer.test.ts"))
      .map((p) => `vitest:test/sandbox/${p}`),
  ]
  const seen = new Set()
  const ids = new Set()
  for (const suite of entries) {
    const key = `${suite.runner}:${suite.path}`
    if (!/^[a-z][a-z0-9-]+$/.test(suite.id) || ids.has(suite.id))
      throw new Error(`Invalid/duplicate suite ID ${suite.id}`)
    if (!files.includes(key) || seen.has(key))
      throw new Error(`Unknown/duplicate suite path ${key}`)
    if (!["ordinary", "expiry", "isolated", "preflight", "external"].includes(suite.phase))
      throw new Error(`Invalid phase ${suite.phase}`)
    const expected = suite.path.startsWith("migration/")
      ? "isolated"
      : suite.path.startsWith("preflight/")
      ? "preflight"
      : suite.path.startsWith("handoff-bridge/")
      ? "external"
      : null
    if (expected ? suite.phase !== expected : !["ordinary", "expiry"].includes(suite.phase))
      throw new Error(`Wrong phase for ${key}`)
    if (
      suite.runner === "playwright" &&
      /warpChain(By|To)/.test(
        readFileSync(resolve(root, "packages/web-wallet/e2e", suite.path), "utf8"),
      ) &&
      suite.phase !== "expiry"
    )
      throw new Error(`Clock-mutating suite must be exclusive: ${key}`)
    ids.add(suite.id)
    seen.add(key)
  }
  const missing = files.filter((key) => !seen.has(key))
  if (missing.length) throw new Error(`Unscheduled suites: ${missing.join(", ")}`)
  const orders = entries
    .filter((s) => s.phase === "expiry")
    .map((s) => s.order)
    .sort((a, b) => a - b)
  if (orders.some((order, i) => order !== i + 1))
    throw new Error("Expiry orders must be consecutive, starting at 1")
  return entries
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  validateSuites()
  const mode = process.argv[2] ?? "isolated"
  if (!["isolated", "canary", "shared"].includes(mode)) throw new Error(`Unknown E2E mode: ${mode}`)
  const { shards } = JSON.parse(
    readFileSync(resolve(root, "packages/web-wallet/e2e/support/shards.json"), "utf8"),
  )
  console.log(
    JSON.stringify(
      mode === "isolated"
        ? shards
        : [
            { name: "shared", shared: mode, sdk: "paylinkEmailSwap.relayer", specs: "" },
            shards.find((shard) => shard.name === "migration"),
          ],
    ),
  )
}
