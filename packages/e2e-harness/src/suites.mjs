import { readdirSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
export const suites = JSON.parse(readFileSync(new URL("../suites.json", import.meta.url), "utf8"))

export function validateSuites(entries = suites) {
  const files = [
    ...readdirSync(resolve(root, "packages/web-wallet/e2e"), { recursive: true })
      .filter((p) => p.endsWith(".spec.ts"))
      .map((p) => `playwright:${p}`),
    // The email paylink suite is not run in CI.
    ...readdirSync(resolve(root, "packages/sdk/test/sandbox"))
      .filter((p) => p.endsWith(".relayer.test.ts") && p !== "paylinkEmailSwap.relayer.test.ts")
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
    if (!["ordinary", "isolated", "preflight"].includes(suite.phase))
      throw new Error(`Invalid phase ${suite.phase}`)
    const expected = suite.path.startsWith("migration/")
      ? "isolated"
      : suite.path.startsWith("preflight/")
      ? "preflight"
      : null
    if (expected ? suite.phase !== expected : suite.phase !== "ordinary")
      throw new Error(`Wrong phase for ${key}`)
    const movesClock =
      suite.runner === "playwright" &&
      /warpChain(By|To)/.test(
        readFileSync(resolve(root, "packages/web-wallet/e2e", suite.path), "utf8"),
      )
    if (movesClock !== (suite.jump === true))
      throw new Error(`A suite is marked jump exactly when it moves the clock: ${key}`)
    ids.add(suite.id)
    seen.add(key)
  }
  const missing = files.filter((key) => !seen.has(key))
  if (missing.length) throw new Error(`Unscheduled suites: ${missing.join(", ")}`)
  return entries
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  validateSuites()
  console.log(`Validated ${suites.length} E2E suites`)
}
